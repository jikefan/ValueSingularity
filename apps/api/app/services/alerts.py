"""Sentinel alert scanning and notification preference orchestration."""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from datetime import date
from uuid import UUID

from app.domain.engines import evaluate_user_alerts
from app.domain.engines.realtime_overlay import apply_live_quote_to_snapshot
from app.domain.errors import NotificationConfigError
from app.domain.models import (
    AlertDeliveryItem,
    AlertScanSummary,
    JournalAction,
    JournalEntryItem,
    LiveQuote,
    NotificationPreferences,
    NotificationPreferencesUpdate,
    StockSnapshotPayload,
    StoredNotificationConfig,
    TriggeredAlertCandidate,
    UserEventCreate,
    WatchlistItem,
)
from app.domain.ports import (
    AlertRepository,
    JournalRepository,
    LiveQuoteFeedPort,
    SettingsRepository,
    StockSnapshotRepository,
    WatchlistRepository,
    WebhookNotifierPort,
)
from app.domain.url_safety import mask_webhook_url

logger = logging.getLogger("vs.alerts")


def _to_public_preferences(config: StoredNotificationConfig) -> NotificationPreferences:
    configured = bool(config.webhook_url)
    return NotificationPreferences(
        in_app_enabled=config.in_app_enabled,
        webhook_enabled=config.webhook_enabled,
        channel_type=config.channel_type,
        webhook_url_configured=configured,
        webhook_url_masked=mask_webhook_url(config.webhook_url) if configured else None,
    )


def _max_date(dates: list[date]) -> date | None:
    return max(dates) if dates else None


def _extract_target_codes(
    watchlist: Sequence[WatchlistItem],
    journal_entries: Sequence[JournalEntryItem],
) -> list[str]:
    return list(
        dict.fromkeys(
            [item.code for item in watchlist if item.alert_enabled]
            + [
                entry.code
                for entry in journal_entries
                if entry.action in {JournalAction.BUY, JournalAction.ADD}
            ]
        )
    )


async def _release_read_tx(repo: object | None) -> None:
    if repo is not None and hasattr(repo, "release_read_transaction"):
        await repo.release_read_transaction()


class AlertScanService:
    def __init__(
        self,
        *,
        watchlist_repo: WatchlistRepository,
        journal_repo: JournalRepository,
        snapshot_repo: StockSnapshotRepository,
        settings_repo: SettingsRepository,
        alert_repo: AlertRepository,
        webhook_notifier: WebhookNotifierPort | None = None,
        live_quote_feed: LiveQuoteFeedPort | None = None,
    ) -> None:
        self._watchlist_repo = watchlist_repo
        self._journal_repo = journal_repo
        self._snapshot_repo = snapshot_repo
        self._settings_repo = settings_repo
        self._alert_repo = alert_repo
        self._webhook_notifier = webhook_notifier
        self._live_quote_feed = live_quote_feed

    async def get_preferences(self, user_id: UUID) -> NotificationPreferences:
        config = await self._settings_repo.get_notification_config(user_id)
        return _to_public_preferences(config)

    async def update_preferences(
        self,
        user_id: UUID,
        payload: NotificationPreferencesUpdate,
    ) -> NotificationPreferences:
        existing = await self._settings_repo.get_notification_config(user_id)
        if payload.webhook_url is None:
            resolved_url = existing.webhook_url
        elif payload.webhook_url == "":
            resolved_url = None
        else:
            resolved_url = payload.webhook_url

        if payload.webhook_enabled and not resolved_url:
            raise NotificationConfigError("启用 Webhook 推送前请先配置有效的公网 Webhook URL")

        updated = StoredNotificationConfig(
            in_app_enabled=payload.in_app_enabled,
            webhook_enabled=payload.webhook_enabled,
            channel_type=payload.channel_type,
            webhook_url=resolved_url,
        )
        saved = await self._settings_repo.save_notification_config(user_id, updated)
        return _to_public_preferences(saved)

    async def list_alerts(self, user_id: UUID, *, limit: int = 50) -> list[AlertDeliveryItem]:
        return await self._alert_repo.list_alerts(user_id, limit=limit)

    async def _apply_live_overlay_to_map(
        self,
        snapshots_by_code: dict[str, StockSnapshotPayload],
        *,
        prefetched_quotes: Mapping[str, LiveQuote] | None = None,
    ) -> dict[str, StockSnapshotPayload]:
        if self._live_quote_feed is None or not snapshots_by_code:
            return snapshots_by_code

        if prefetched_quotes is not None:
            quotes: dict[str, LiveQuote] = dict(prefetched_quotes)
        else:
            quotes = {}
            try:
                _, cached_market = await self._live_quote_feed.get_cached_market_quotes()
                quotes.update(cached_market)
            except Exception as exc:
                logger.warning("读取全市场缓存行情失败: %s", exc.__class__.__name__)
            missing = [code for code in snapshots_by_code if code not in quotes]
            if missing:
                await _release_read_tx(self._snapshot_repo)
                try:
                    fetched = await self._live_quote_feed.get_stock_quotes(missing)
                    quotes.update(fetched)
                except Exception as exc:
                    logger.warning("获取哨兵实时报价失败: %s", exc.__class__.__name__)

        if not quotes:
            return snapshots_by_code

        return {
            code: (
                apply_live_quote_to_snapshot(snap, quotes[code], include_sensitivity=False)
                if code in quotes
                else snap
            )
            for code, snap in snapshots_by_code.items()
        }

    async def _evaluate_and_deliver_user(
        self,
        user_id: UUID,
        watchlist: Sequence[WatchlistItem],
        journal_entries: Sequence[JournalEntryItem],
        target_codes: Sequence[str],
        *,
        prefetched_quotes: Mapping[str, LiveQuote] | None = None,
    ) -> AlertScanSummary:
        snapshots_by_code = (
            await self._snapshot_repo.get_snapshots_for_compare(target_codes)
            if target_codes
            else {}
        )
        snapshots_by_code = await self._apply_live_overlay_to_map(
            snapshots_by_code, prefetched_quotes=prefetched_quotes
        )
        as_of = _max_date([snap.as_of for snap in snapshots_by_code.values()])

        evaluation = evaluate_user_alerts(
            user_id,
            watchlist,
            journal_entries,
            snapshots_by_code,
        )
        if not evaluation.candidates:
            return AlertScanSummary(
                as_of=as_of,
                users_scanned=1,
                evaluated_rules=evaluation.evaluated_rules,
            )

        config = await self._settings_repo.get_notification_config(user_id)
        webhook_active = bool(config.webhook_enabled and config.webhook_url)
        if not config.in_app_enabled and not webhook_active:
            return AlertScanSummary(
                as_of=as_of,
                users_scanned=1,
                evaluated_rules=evaluation.evaluated_rules,
                matched_count=len(evaluation.candidates),
            )

        initial_channel = config.channel_type if webhook_active else "in_app"
        initial_status = "pending" if webhook_active else "recorded"

        inserted_pairs: list[tuple[TriggeredAlertCandidate, AlertDeliveryItem]] = []
        for candidate in evaluation.candidates:
            audit_event = (
                UserEventCreate(
                    type="alert_triggered",
                    code=candidate.code,
                    meta={
                        "source_type": candidate.source_type,
                        "rule_signature": candidate.rule_signature,
                        "detail": candidate.detail[:500],
                    },
                )
                if config.in_app_enabled
                else None
            )
            delivery, inserted = await self._alert_repo.insert_alert_if_new(
                candidate,
                channel=initial_channel,
                status=initial_status,
                audit_event=audit_event,
            )
            if inserted and delivery is not None:
                inserted_pairs.append((candidate, delivery))

        deliveries = [delivery for _, delivery in inserted_pairs]
        webhook_sent_count = 0
        webhook_failed_count = 0

        if inserted_pairs and webhook_active:
            if self._webhook_notifier is not None:
                try:
                    ok = await self._webhook_notifier.send_alerts(
                        config, [candidate for candidate, _ in inserted_pairs]
                    )
                except Exception as exc:
                    logger.warning(
                        "Webhook 通知器执行异常 user_id=%s: %s",
                        user_id,
                        exc.__class__.__name__,
                    )
                    ok = False
                except BaseException:
                    logger.warning("Webhook 发送任务被中断 user_id=%s", user_id)
                    raise
            else:
                ok = False

            final_status = "sent" if ok else "webhook_failed"
            updated_deliveries: list[AlertDeliveryItem] = []
            for _, delivery in inserted_pairs:
                updated_item = await self._alert_repo.update_delivery_status(
                    delivery.id,
                    channel=config.channel_type,
                    status=final_status,
                )
                updated_deliveries.append(updated_item if updated_item is not None else delivery)
            deliveries = updated_deliveries

            if ok:
                webhook_sent_count = len(inserted_pairs)
            else:
                webhook_failed_count = len(inserted_pairs)

        return AlertScanSummary(
            as_of=as_of,
            users_scanned=1,
            evaluated_rules=evaluation.evaluated_rules,
            matched_count=len(evaluation.candidates),
            newly_triggered_count=len(deliveries),
            webhook_sent_count=webhook_sent_count,
            webhook_failed_count=webhook_failed_count,
            deliveries=deliveries,
        )

    async def scan_user(self, user_id: UUID) -> AlertScanSummary:
        watchlist = await self._watchlist_repo.list(user_id)
        journal_entries = await self._journal_repo.list_holding_lifecycle_entries(user_id)
        target_codes = _extract_target_codes(watchlist, journal_entries)
        return await self._evaluate_and_deliver_user(
            user_id, watchlist, journal_entries, target_codes
        )

    async def scan_all_users(self) -> AlertScanSummary:
        user_ids = await self._alert_repo.list_users_with_alert_targets()
        if not user_ids:
            return AlertScanSummary(users_scanned=0)

        shared_quotes: dict[str, LiveQuote] | None = None
        user_contexts: list[
            tuple[UUID, list[WatchlistItem], list[JournalEntryItem], list[str]]
        ] = []

        if self._live_quote_feed is not None:
            for user_id in user_ids:
                try:
                    watchlist = await self._watchlist_repo.list(user_id)
                    journal_entries = await self._journal_repo.list_holding_lifecycle_entries(
                        user_id
                    )
                    target_codes = _extract_target_codes(watchlist, journal_entries)
                    user_contexts.append((user_id, watchlist, journal_entries, target_codes))
                except Exception as exc:
                    logger.warning(
                        "用户哨兵加载异常已跳过 user_id=%s: %s",
                        user_id,
                        exc.__class__.__name__,
                    )

            all_codes = list(
                dict.fromkeys(code for _, _, _, codes in user_contexts for code in codes)
            )
            shared_quotes = {}
            try:
                _, cached_market = await self._live_quote_feed.get_cached_market_quotes()
                shared_quotes.update(cached_market)
            except Exception as exc:
                logger.warning("读取全市场缓存行情失败: %s", exc.__class__.__name__)

            missing = [code for code in all_codes if code not in shared_quotes]
            if missing:
                await _release_read_tx(self._snapshot_repo)
                try:
                    fetched = await self._live_quote_feed.get_stock_quotes(missing)
                    shared_quotes.update(fetched)
                except Exception as exc:
                    logger.warning("批量获取哨兵实时报价失败: %s", exc.__class__.__name__)

        dates: list[date] = []
        users_scanned = 0
        evaluated_rules = 0
        matched_count = 0
        newly_triggered_count = 0
        webhook_sent_count = 0
        webhook_failed_count = 0
        deliveries: list[AlertDeliveryItem] = []

        targets: list[
            tuple[UUID, list[WatchlistItem] | None, list[JournalEntryItem] | None, list[str] | None]
        ] = (
            [(uid, wl, je, codes) for uid, wl, je, codes in user_contexts]
            if self._live_quote_feed is not None
            else [(uid, None, None, None) for uid in user_ids]
        )

        for user_id, wl, je, codes in targets:
            try:
                if wl is not None and je is not None and codes is not None:
                    summary = await self._evaluate_and_deliver_user(
                        user_id, wl, je, codes, prefetched_quotes=shared_quotes
                    )
                else:
                    summary = await self.scan_user(user_id)
            except Exception as exc:
                logger.warning(
                    "用户哨兵扫描异常已跳过 user_id=%s: %s",
                    user_id,
                    exc.__class__.__name__,
                )
                continue
            users_scanned += 1
            if summary.as_of is not None:
                dates.append(summary.as_of)
            evaluated_rules += summary.evaluated_rules
            matched_count += summary.matched_count
            newly_triggered_count += summary.newly_triggered_count
            webhook_sent_count += summary.webhook_sent_count
            webhook_failed_count += summary.webhook_failed_count
            deliveries.extend(summary.deliveries)

        return AlertScanSummary(
            as_of=_max_date(dates),
            users_scanned=users_scanned,
            evaluated_rules=evaluated_rules,
            matched_count=matched_count,
            newly_triggered_count=newly_triggered_count,
            webhook_sent_count=webhook_sent_count,
            webhook_failed_count=webhook_failed_count,
            deliveries=deliveries,
        )


__all__ = ["AlertScanService", "NotificationConfigError"]
