"""Market service — orchestration only, no I/O of its own."""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Mapping, Sequence
from datetime import datetime

from app.domain.engines.discovery import build_market_discovery_board
from app.domain.engines.realtime_overlay import (
    apply_live_quote_to_snapshot,
    apply_live_quotes_to_overview,
)
from app.domain.errors import MarketSnapshotUnavailableError
from app.domain.models import (
    LiveQuote,
    MarketDiscoveryResponse,
    MarketLiveQuotesBundle,
    MarketOverview,
    QuoteFreshnessMode,
    StockSnapshotPayload,
)
from app.domain.ports import LiveQuoteFeedPort, MarketRepository, StockSnapshotRepository

logger = logging.getLogger("vs.services.market")

_OFFLOAD_THRESHOLD = 200
_MAX_CACHE_ENTRIES = 8

_DISCOVERY_CACHE: dict[tuple[object, ...], MarketDiscoveryResponse] = {}
_DISCOVERY_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[tuple[object, ...], asyncio.Lock]
] = weakref.WeakKeyDictionary()


def clear_market_realtime_caches() -> None:
    """Clear shared market discovery real-time caches for test isolation."""
    _DISCOVERY_CACHE.clear()
    _DISCOVERY_LOCKS.clear()


def _get_discovery_lock(cache_key: tuple[object, ...]) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    loop_locks = _DISCOVERY_LOCKS.setdefault(loop, {})
    lock = loop_locks.get(cache_key)
    if lock is None:
        lock = asyncio.Lock()
        loop_locks[cache_key] = lock
    return lock


async def _get_summary_epoch(snapshot_repo: StockSnapshotRepository | None) -> int:
    if snapshot_repo is None or not hasattr(snapshot_repo, "get_summary_epoch"):
        return 0
    return await snapshot_repo.get_summary_epoch()


async def _release_read_tx(repo: object | None) -> None:
    if repo is not None and hasattr(repo, "release_read_transaction"):
        await repo.release_read_transaction()


def _build_overlaid_discovery(
    overview: MarketOverview,
    snapshots: Sequence[StockSnapshotPayload],
    market_quotes: Mapping[str, LiveQuote],
    *,
    realtime: bool,
) -> MarketDiscoveryResponse:
    overlaid_snapshots: list[StockSnapshotPayload] = []
    live_count = 0
    snap_has_live = False
    snap_has_post_close = False
    snap_updated_at: datetime | None = None
    snap_source: str | None = None

    if realtime and market_quotes:
        for snap in snapshots:
            quote = market_quotes.get(snap.code)
            updated = (
                apply_live_quote_to_snapshot(snap, quote, include_sensitivity=False)
                if quote is not None
                else snap
            )
            overlaid_snapshots.append(updated)
            if updated is not snap and updated.quote_status in {"live", "post_close"}:
                live_count += 1
                if updated.quote_status == "live":
                    snap_has_live = True
                else:
                    snap_has_post_close = True
                if updated.quote_updated_at is not None and (
                    snap_updated_at is None or updated.quote_updated_at > snap_updated_at
                ):
                    snap_updated_at = updated.quote_updated_at
                    snap_source = updated.quote_source
    else:
        overlaid_snapshots = list(snapshots)

    board = build_market_discovery_board(overview, overlaid_snapshots)

    if not realtime:
        quote_status: QuoteFreshnessMode = "snapshot"
        quote_updated_at: datetime | None = None
        quote_source: str | None = None
        final_live_count = 0
    elif overview.quote_status in {"live", "post_close"}:
        quote_status = overview.quote_status
        quote_updated_at = overview.quote_updated_at
        quote_source = overview.quote_source
        final_live_count = live_count
    elif live_count > 0:
        quote_status = (
            "live" if snap_has_live else ("post_close" if snap_has_post_close else "snapshot")
        )
        quote_updated_at = snap_updated_at
        quote_source = snap_source
        final_live_count = live_count
    else:
        quote_status = "snapshot"
        quote_updated_at = None
        quote_source = None
        final_live_count = 0

    return board.model_copy(
        update={
            "quote_status": quote_status,
            "quote_updated_at": quote_updated_at,
            "quote_source": quote_source,
            "live_quote_count": final_live_count,
        }
    )


class MarketService:
    def __init__(
        self,
        repository: MarketRepository,
        snapshot_repo: StockSnapshotRepository | None = None,
        live_quote_feed: LiveQuoteFeedPort | None = None,
    ) -> None:
        self._repository = repository
        self._snapshot_repo = snapshot_repo
        self._live_quote_feed = live_quote_feed

    async def overview(
        self,
        *,
        realtime: bool = True,
        refresh_quote: bool = False,
    ) -> MarketOverview:
        base_overview = await self._repository.overview()
        if not realtime or self._live_quote_feed is None:
            return base_overview

        await _release_read_tx(self._repository)
        live_bundle: MarketLiveQuotesBundle | None = None
        market_quotes: dict[str, LiveQuote] = {}
        try:
            live_bundle, (_, market_quotes) = await asyncio.gather(
                self._live_quote_feed.get_market_live_bundle(force_refresh=refresh_quote),
                self._live_quote_feed.get_cached_market_quotes(),
            )
        except Exception as exc:
            logger.warning("获取大盘实时行情失败: %s", exc.__class__.__name__)
            return base_overview

        return apply_live_quotes_to_overview(
            base_overview,
            live_bundle,
            market_quotes=market_quotes,
        )

    async def discovery(self, *, realtime: bool = True) -> MarketDiscoveryResponse:
        overlaid_overview = await self.overview(realtime=realtime)
        snapshots = (
            await self._snapshot_repo.list_all_snapshots()
            if self._snapshot_repo is not None
            else []
        )
        summary_epoch = await _get_summary_epoch(self._snapshot_repo)

        quote_epoch = 0
        market_quotes: dict[str, LiveQuote] = {}
        if realtime and self._live_quote_feed is not None:
            try:
                quote_epoch, market_quotes = await self._live_quote_feed.get_cached_market_quotes()
            except Exception as exc:
                logger.warning("读取全市场缓存行情失败: %s", exc.__class__.__name__)

        if summary_epoch > 0:
            overview_key = (
                overlaid_overview.as_of,
                overlaid_overview.generated_at,
                overlaid_overview.quote_status,
                overlaid_overview.quote_updated_at,
                overlaid_overview.temperature.score,
                overlaid_overview.cross_asset.gold_price_cny
                if overlaid_overview.cross_asset is not None
                else None,
            )
            feed_scope = (
                id(self._live_quote_feed) if (realtime and self._live_quote_feed is not None) else 0
            )
            cache_key: tuple[object, ...] = (
                feed_scope,
                summary_epoch,
                quote_epoch,
                overview_key,
                realtime,
            )
            cached = _DISCOVERY_CACHE.get(cache_key)
            if cached is not None:
                return cached

            lock = _get_discovery_lock(cache_key)
            async with lock:
                cached = _DISCOVERY_CACHE.get(cache_key)
                if cached is not None:
                    return cached

                if len(snapshots) > _OFFLOAD_THRESHOLD:
                    board = await asyncio.to_thread(
                        _build_overlaid_discovery,
                        overlaid_overview,
                        snapshots,
                        market_quotes,
                        realtime=realtime,
                    )
                else:
                    board = _build_overlaid_discovery(
                        overlaid_overview,
                        snapshots,
                        market_quotes,
                        realtime=realtime,
                    )
                if len(_DISCOVERY_CACHE) >= _MAX_CACHE_ENTRIES:
                    _DISCOVERY_CACHE.clear()
                _DISCOVERY_CACHE[cache_key] = board
                return board

        if len(snapshots) > _OFFLOAD_THRESHOLD:
            return await asyncio.to_thread(
                _build_overlaid_discovery,
                overlaid_overview,
                snapshots,
                market_quotes,
                realtime=realtime,
            )
        return _build_overlaid_discovery(
            overlaid_overview,
            snapshots,
            market_quotes,
            realtime=realtime,
        )


__all__ = [
    "MarketService",
    "MarketSnapshotUnavailableError",
    "clear_market_realtime_caches",
]
