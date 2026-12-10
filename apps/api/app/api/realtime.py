"""Background scheduler for real-time market quote polling and intraday sentinel scans."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress
from datetime import datetime, time

from app.adapters.postgres.alert import PostgresAlertRepository, PostgresSettingsRepository
from app.adapters.postgres.journal import PostgresJournalRepository
from app.adapters.postgres.market import PostgresMarketRepository, PostgresStockMetaRepository
from app.adapters.postgres.snapshot import PostgresStockSnapshotRepository
from app.adapters.postgres.watchlist import PostgresWatchlistRepository
from app.adapters.realtime.quote_feed import CompositeLiveQuoteFeed
from app.db.session import AsyncSessionLocal
from app.domain.errors import MarketSnapshotUnavailableError
from app.domain.market_clock import SHANGHAI_TZ, is_a_share_trading_session, to_shanghai
from app.domain.models import StockExchange
from app.domain.ports import WebhookNotifierPort
from app.services.alerts import AlertScanService
from app.settings import settings

logger = logging.getLogger("vs.api.realtime")


class RealtimeBackgroundScheduler:
    """Lifecycle-managed background loops for market-wide quote polling and alert scanning."""

    def __init__(
        self,
        quote_feed: CompositeLiveQuoteFeed,
        *,
        webhook_notifier: WebhookNotifierPort | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._quote_feed = quote_feed
        self._webhook_notifier = webhook_notifier
        self._now_fn = now_fn
        self._tasks: list[asyncio.Task[None]] = []
        self._stopped = False

    def _now(self) -> datetime:
        if self._now_fn is not None:
            return to_shanghai(self._now_fn())
        return datetime.now(SHANGHAI_TZ)

    async def run_bulk_poll_once(self) -> int:
        now = self._now()
        today = now.date()
        in_session = is_a_share_trading_session(now)
        post_close_due = False
        if not in_session and now.weekday() < 5 and now.time() >= time(15, 5):
            last_poll = await self._quote_feed.get_last_market_poll_date()
            post_close_due = last_poll is None or last_poll < today

        if not in_session and not post_close_due:
            return 0

        items: list[tuple[str, StockExchange]] = []
        async with AsyncSessionLocal() as session:
            if not in_session:
                try:
                    overview = await PostgresMarketRepository(session).overview()
                except MarketSnapshotUnavailableError:
                    overview = None
                if overview is not None and overview.as_of >= today:
                    await session.rollback()
                    return 0
            items = await PostgresStockMetaRepository(session).list_active_code_exchanges()
            # Release read transaction before issuing outbound HTTP quote requests.
            await session.rollback()

        count = 0
        if items:
            count = await self._quote_feed.refresh_all_market_quotes(items, now=now)
        await self._quote_feed.get_market_live_bundle()
        return count

    async def run_alert_scan_once(self) -> int:
        now = self._now()
        if not is_a_share_trading_session(now):
            return 0

        today = now.date()
        _, cached_quotes = await self._quote_feed.get_cached_market_quotes()
        if not cached_quotes or not any(
            to_shanghai(quote.quote_time).date() == today for quote in cached_quotes.values()
        ):
            return 0

        async with AsyncSessionLocal() as session:
            service = AlertScanService(
                watchlist_repo=PostgresWatchlistRepository(session),
                journal_repo=PostgresJournalRepository(session),
                snapshot_repo=PostgresStockSnapshotRepository(session),
                settings_repo=PostgresSettingsRepository(session),
                alert_repo=PostgresAlertRepository(session),
                webhook_notifier=self._webhook_notifier,
                live_quote_feed=self._quote_feed,
            )
            summary = await service.scan_all_users()
            return summary.newly_triggered_count

    async def _bulk_poll_loop(self) -> None:
        while not self._stopped:
            try:
                await self.run_bulk_poll_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("全市场实时行情轮询异常: %s", exc.__class__.__name__)
            await asyncio.sleep(settings.realtime_bulk_poll_interval_seconds)

    async def _alert_scan_loop(self) -> None:
        while not self._stopped:
            await asyncio.sleep(settings.realtime_alert_scan_interval_seconds)
            if self._stopped:
                break
            try:
                await self.run_alert_scan_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("盘中哨兵巡检异常: %s", exc.__class__.__name__)

    def start(self) -> None:
        if self._tasks:
            return
        self._stopped = False
        self._tasks = [
            asyncio.create_task(self._bulk_poll_loop(), name="realtime-bulk-quote-poll"),
            asyncio.create_task(self._alert_scan_loop(), name="realtime-alert-scan"),
        ]

    async def stop(self) -> None:
        self._stopped = True
        if not self._tasks:
            return
        tasks = list(self._tasks)
        self._tasks.clear()
        for task in tasks:
            if not task.done():
                task.cancel()
        with suppress(asyncio.CancelledError):
            await asyncio.gather(*tasks, return_exceptions=True)
