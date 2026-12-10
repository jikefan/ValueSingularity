"""Stock service — orchestration only, no SQL or HTTP details."""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Mapping, Sequence
from datetime import datetime

from app.domain.engines.realtime_overlay import apply_live_quote_to_snapshot
from app.domain.engines.screener import screen_snapshots
from app.domain.errors import SnapshotNotReadyError, StockNotFoundError
from app.domain.models import (
    LiveQuote,
    QuoteFreshnessMode,
    ScreenerQualityFilter,
    ScreenerSortDir,
    ScreenerSortField,
    StockCompareItem,
    StockDetail,
    StockMetaRecord,
    StockScreenerResponse,
    StockSnapshotPayload,
)
from app.domain.ports import LiveQuoteFeedPort, StockMetaRepository, StockSnapshotRepository

logger = logging.getLogger("vs.services.stock")

_OFFLOAD_THRESHOLD = 200
_MAX_CACHE_ENTRIES = 8

_ScreenerCacheValue = tuple[
    list[StockSnapshotPayload],
    QuoteFreshnessMode,
    datetime | None,
    str | None,
    int,
]
_SCREENER_BASE_CACHE: dict[tuple[object, ...], _ScreenerCacheValue] = {}
_SCREENER_CACHE_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[tuple[object, ...], asyncio.Lock]
] = weakref.WeakKeyDictionary()


def clear_stock_realtime_caches() -> None:
    """Clear shared screener real-time overlay caches for test isolation."""
    _SCREENER_BASE_CACHE.clear()
    _SCREENER_CACHE_LOCKS.clear()


def _get_screener_lock(cache_key: tuple[object, ...]) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    loop_locks = _SCREENER_CACHE_LOCKS.setdefault(loop, {})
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


def _overlay_screener_snapshots(
    snapshots: Sequence[StockSnapshotPayload],
    market_quotes: Mapping[str, LiveQuote],
) -> _ScreenerCacheValue:
    if not market_quotes or not snapshots:
        return list(snapshots), "snapshot", None, None, 0

    overlaid: list[StockSnapshotPayload] = []
    live_count = 0
    has_live = False
    has_post_close = False
    latest_updated_at: datetime | None = None
    latest_source: str | None = None

    for snap in snapshots:
        quote = market_quotes.get(snap.code)
        updated = (
            apply_live_quote_to_snapshot(snap, quote, include_sensitivity=False)
            if quote is not None
            else snap
        )
        overlaid.append(updated)
        if updated is not snap and updated.quote_status in {"live", "post_close"}:
            live_count += 1
            if updated.quote_status == "live":
                has_live = True
            else:
                has_post_close = True
            if updated.quote_updated_at is not None and (
                latest_updated_at is None or updated.quote_updated_at > latest_updated_at
            ):
                latest_updated_at = updated.quote_updated_at
                latest_source = updated.quote_source

    if has_live:
        quote_status: QuoteFreshnessMode = "live"
    elif has_post_close:
        quote_status = "post_close"
    else:
        quote_status = "snapshot"

    return overlaid, quote_status, latest_updated_at, latest_source, live_count


class StockService:
    def __init__(
        self,
        repository: StockMetaRepository,
        snapshot_repo: StockSnapshotRepository | None = None,
        live_quote_feed: LiveQuoteFeedPort | None = None,
    ) -> None:
        self._repository = repository
        self._snapshot_repo = snapshot_repo
        self._live_quote_feed = live_quote_feed

    async def search(self, query: str, *, limit: int = 10) -> list[StockMetaRecord]:
        return await self._repository.search(query, limit=limit)

    async def detail(self, code: str) -> StockDetail:
        item = await self._repository.get_detail(code)
        if item is None:
            raise StockNotFoundError(code)
        return item

    async def snapshot(
        self,
        code: str,
        *,
        realtime: bool = True,
        refresh_quote: bool = False,
    ) -> StockSnapshotPayload:
        payload: StockSnapshotPayload | None = None
        if self._snapshot_repo is not None:
            payload = await self._snapshot_repo.get_snapshot(code)

        if payload is None:
            detail = await self._repository.get_detail(code)
            if detail is None:
                raise StockNotFoundError(code)
            raise SnapshotNotReadyError(code)

        if realtime and self._live_quote_feed is not None:
            await _release_read_tx(self._snapshot_repo)
            try:
                quotes = await self._live_quote_feed.get_stock_quotes(
                    [code], force_refresh=refresh_quote
                )
            except Exception as exc:
                logger.warning("获取个股实时报价失败 (%s): %s", code, exc.__class__.__name__)
                quotes = {}
            quote = quotes.get(code)
            if quote is not None:
                payload = apply_live_quote_to_snapshot(payload, quote, include_sensitivity=True)

        return payload

    async def compare(
        self,
        codes: Sequence[str],
        *,
        realtime: bool = True,
    ) -> list[StockCompareItem]:
        ordered_codes = list(dict.fromkeys(codes))
        metas = await self._repository.list_by_codes(ordered_codes)
        meta_by_code = {item.code: item for item in metas}
        for code in ordered_codes:
            if code not in meta_by_code:
                raise StockNotFoundError(code)

        snapshots = (
            await self._snapshot_repo.get_snapshots_for_compare(ordered_codes)
            if self._snapshot_repo is not None
            else {}
        )
        if realtime and self._live_quote_feed is not None and snapshots:
            await _release_read_tx(self._snapshot_repo)
            try:
                quotes = await self._live_quote_feed.get_stock_quotes(list(snapshots.keys()))
            except Exception as exc:
                logger.warning("获取对比股票实时报价失败: %s", exc.__class__.__name__)
                quotes = {}
            for code, base_snap in list(snapshots.items()):
                quote = quotes.get(code)
                if quote is not None:
                    snapshots[code] = apply_live_quote_to_snapshot(
                        base_snap, quote, include_sensitivity=False
                    )

        items: list[StockCompareItem] = []
        for code in ordered_codes:
            compare_snap = snapshots.get(code)
            items.append(
                StockCompareItem(
                    code=code,
                    meta=meta_by_code[code],
                    snapshot_available=compare_snap is not None,
                    snapshot_as_of=compare_snap.as_of if compare_snap is not None else None,
                    metrics=compare_snap.peer_metrics if compare_snap is not None else None,
                )
            )
        return items

    async def screener(
        self,
        *,
        zero_red_only: bool = False,
        max_pe_percentile: float | None = None,
        min_roe: float | None = None,
        min_dividend_yield: float | None = None,
        industry: str | None = None,
        query: str | None = None,
        quality_filter: ScreenerQualityFilter = "all",
        sort_by: ScreenerSortField = "total_score",
        sort_dir: ScreenerSortDir = "desc",
        limit: int = 50,
        realtime: bool = True,
    ) -> StockScreenerResponse:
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

        if summary_epoch > 0 and realtime and market_quotes:
            feed_scope = id(self._live_quote_feed) if self._live_quote_feed is not None else 0
            cache_key: tuple[object, ...] = (feed_scope, summary_epoch, quote_epoch, realtime)
            cached = _SCREENER_BASE_CACHE.get(cache_key)
            if cached is None:
                lock = _get_screener_lock(cache_key)
                async with lock:
                    cached = _SCREENER_BASE_CACHE.get(cache_key)
                    if cached is None:
                        if len(snapshots) > _OFFLOAD_THRESHOLD:
                            cached = await asyncio.to_thread(
                                _overlay_screener_snapshots, snapshots, market_quotes
                            )
                        else:
                            cached = _overlay_screener_snapshots(snapshots, market_quotes)
                        if len(_SCREENER_BASE_CACHE) >= _MAX_CACHE_ENTRIES:
                            _SCREENER_BASE_CACHE.clear()
                        _SCREENER_BASE_CACHE[cache_key] = cached
            overlaid_snapshots, quote_status, quote_updated_at, quote_source, live_count = cached
        elif realtime and market_quotes:
            if len(snapshots) > _OFFLOAD_THRESHOLD:
                (
                    overlaid_snapshots,
                    quote_status,
                    quote_updated_at,
                    quote_source,
                    live_count,
                ) = await asyncio.to_thread(_overlay_screener_snapshots, snapshots, market_quotes)
            else:
                (
                    overlaid_snapshots,
                    quote_status,
                    quote_updated_at,
                    quote_source,
                    live_count,
                ) = _overlay_screener_snapshots(snapshots, market_quotes)
        else:
            overlaid_snapshots = snapshots
            quote_status = "snapshot"
            quote_updated_at = None
            quote_source = None
            live_count = 0

        if len(overlaid_snapshots) > _OFFLOAD_THRESHOLD:
            response = await asyncio.to_thread(
                screen_snapshots,
                overlaid_snapshots,
                zero_red_only=zero_red_only,
                max_pe_percentile=max_pe_percentile,
                min_roe=min_roe,
                min_dividend_yield=min_dividend_yield,
                industry=industry,
                query=query,
                quality_filter=quality_filter,
                sort_by=sort_by,
                sort_dir=sort_dir,
                limit=limit,
            )
        else:
            response = screen_snapshots(
                overlaid_snapshots,
                zero_red_only=zero_red_only,
                max_pe_percentile=max_pe_percentile,
                min_roe=min_roe,
                min_dividend_yield=min_dividend_yield,
                industry=industry,
                query=query,
                quality_filter=quality_filter,
                sort_by=sort_by,
                sort_dir=sort_dir,
                limit=limit,
            )

        return response.model_copy(
            update={
                "quote_status": quote_status,
                "quote_updated_at": quote_updated_at,
                "quote_source": quote_source,
                "live_quote_count": live_count,
            }
        )


__all__ = [
    "SnapshotNotReadyError",
    "StockNotFoundError",
    "StockService",
    "clear_stock_realtime_caches",
]
