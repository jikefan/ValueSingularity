"""Async dual-source (Tencent primary, Sina fallback + AU0 gold) live quote adapter."""

from __future__ import annotations

import asyncio
import logging
import time
import weakref
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime

import httpx

from app.adapters.realtime.parsers import (
    SINA_GOLD_SYMBOL,
    TENCENT_MARKET_INDEX_SYMBOLS,
    GoldLiveQuote,
    parse_sina_gold_quote,
    parse_sina_index_quotes,
    parse_sina_quote_response,
    parse_tencent_index_quotes,
    parse_tencent_quote_response,
    to_prefixed_a_share_symbol,
)
from app.domain.market_clock import (
    SHANGHAI_TZ,
    is_a_share_trading_session,
    to_shanghai,
    today_shanghai,
)
from app.domain.models import LiveQuote, MarketLiveQuotesBundle, StockExchange
from app.settings import settings

logger = logging.getLogger("vs.adapters.realtime")

_TENCENT_QUOTE_URL = "https://web.sqt.gtimg.cn/q={symbols}"
_SINA_QUOTE_URL = "https://hq.sinajs.cn/list={symbols}"
_SINA_HEADERS = {"Referer": "https://finance.sina.com.cn"}

_LOOP_CLIENTS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[int, httpx.AsyncClient]
] = weakref.WeakKeyDictionary()
_LOOP_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[int, dict[str, asyncio.Lock]]
] = weakref.WeakKeyDictionary()


@dataclass(frozen=True, slots=True)
class _CompactQuoteSlot:
    code: str
    exchange: StockExchange
    price: float
    prev_close: float | None
    change_pct: float | None
    pe_ttm: float | None
    pb: float | None
    total_mv_yuan: float | None
    turnover_pct: float | None
    quote_time: datetime
    source: str
    fetched_at_monotonic: float


def _to_slot(quote: LiveQuote, fetched_at_monotonic: float) -> _CompactQuoteSlot:
    return _CompactQuoteSlot(
        code=quote.code,
        exchange=quote.exchange,
        price=quote.price,
        prev_close=quote.prev_close,
        change_pct=quote.change_pct,
        pe_ttm=quote.pe_ttm,
        pb=quote.pb,
        total_mv_yuan=quote.total_mv_yuan,
        turnover_pct=quote.turnover_pct,
        quote_time=quote.quote_time,
        source=quote.source,
        fetched_at_monotonic=fetched_at_monotonic,
    )


def _from_slot(slot: _CompactQuoteSlot) -> LiveQuote:
    return LiveQuote(
        code=slot.code,
        exchange=slot.exchange,
        price=slot.price,
        prev_close=slot.prev_close,
        change_pct=slot.change_pct,
        pe_ttm=slot.pe_ttm,
        pb=slot.pb,
        total_mv_yuan=slot.total_mv_yuan,
        turnover_pct=slot.turnover_pct,
        quote_time=slot.quote_time,
        source=slot.source,
    )


def clear_realtime_feed_caches() -> None:
    """Clear event-loop bound client and lock registries for test isolation."""
    _LOOP_CLIENTS.clear()
    _LOOP_LOCKS.clear()


def _decode_gb18030(content: bytes) -> str:
    return content.decode("gb18030", errors="replace")


class CompositeLiveQuoteFeed:
    """Dual-source live quote feed with compact in-memory market store and loop-safe HTTP pool."""

    def __init__(
        self,
        *,
        stock_ttl_seconds: float | None = None,
        market_ttl_seconds: float | None = None,
        post_close_ttl_seconds: float | None = None,
        request_timeout_seconds: float | None = None,
        batch_size: int | None = None,
        max_concurrency: int | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._stock_ttl_seconds = (
            stock_ttl_seconds
            if stock_ttl_seconds is not None
            else settings.realtime_stock_ttl_seconds
        )
        self._market_ttl_seconds = (
            market_ttl_seconds
            if market_ttl_seconds is not None
            else settings.realtime_market_ttl_seconds
        )
        self._post_close_ttl_seconds = (
            post_close_ttl_seconds
            if post_close_ttl_seconds is not None
            else settings.realtime_post_close_ttl_seconds
        )
        self._request_timeout_seconds = (
            request_timeout_seconds
            if request_timeout_seconds is not None
            else settings.realtime_request_timeout_seconds
        )
        self._batch_size = max(1, batch_size or settings.realtime_batch_size)
        self._max_concurrency = max(1, max_concurrency or settings.realtime_max_concurrency)
        self._transport = transport
        self._now_fn = now_fn

        self._stock_quotes_store: dict[str, _CompactQuoteSlot] = {}
        self._market_quotes_store: dict[str, _CompactQuoteSlot] = {}
        self._market_quote_epoch: int = 0
        self._last_market_poll_date: date | None = None

        self._market_bundle: MarketLiveQuotesBundle | None = None
        self._market_bundle_fetched_at: float = 0.0

    def _current_time(self) -> datetime:
        if self._now_fn is not None:
            return to_shanghai(self._now_fn())
        return datetime.now(SHANGHAI_TZ)

    def _effective_ttl(self, *, in_session_ttl: float, now: datetime) -> float:
        if is_a_share_trading_session(now):
            return in_session_ttl
        return self._post_close_ttl_seconds

    def _get_lock(self, key: str) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        per_feed = _LOOP_LOCKS.setdefault(loop, {}).setdefault(id(self), {})
        lock = per_feed.get(key)
        if lock is None:
            lock = asyncio.Lock()
            per_feed[key] = lock
        return lock

    def _get_client(self) -> httpx.AsyncClient:
        loop = asyncio.get_running_loop()
        loop_clients = _LOOP_CLIENTS.setdefault(loop, {})
        client = loop_clients.get(id(self))
        if client is None or client.is_closed:
            client = httpx.AsyncClient(
                timeout=httpx.Timeout(self._request_timeout_seconds),
                transport=self._transport,
                follow_redirects=True,
            )
            loop_clients[id(self)] = client
        return client

    def _lookup_fresh_slot(
        self, code: str, *, ttl: float, now_mono: float
    ) -> _CompactQuoteSlot | None:
        s1 = self._stock_quotes_store.get(code)
        s2 = self._market_quotes_store.get(code)
        best: _CompactQuoteSlot | None = None
        if s1 is not None and s2 is not None:
            best = s1 if s1.fetched_at_monotonic >= s2.fetched_at_monotonic else s2
        else:
            best = s1 or s2
        if best is not None and (now_mono - best.fetched_at_monotonic) < ttl:
            return best
        return None

    async def _fetch_text(self, url: str, *, headers: dict[str, str] | None = None) -> str | None:
        client = self._get_client()
        try:
            response = await client.get(url, headers=headers)
        except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError) as exc:
            logger.warning("行情请求异常 (%s): %s", url.split("?")[0], exc.__class__.__name__)
            return None
        if response.status_code != 200:
            logger.warning(
                "行情接口返回非 200 (%s): status=%d", url.split("?")[0], response.status_code
            )
            return None
        return _decode_gb18030(response.content)

    async def _fetch_stock_chunk(
        self,
        chunk: Sequence[tuple[str, str]],
        *,
        now: datetime,
    ) -> dict[str, LiveQuote]:
        if not chunk:
            return {}
        symbols_csv = ",".join(sym for _, sym in chunk)
        result: dict[str, LiveQuote] = {}

        tencent_text = await self._fetch_text(_TENCENT_QUOTE_URL.format(symbols=symbols_csv))
        if tencent_text:
            result.update(parse_tencent_quote_response(tencent_text, now=now))

        missing = [(code, sym) for code, sym in chunk if code not in result]
        if missing:
            missing_csv = ",".join(sym for _, sym in missing)
            sina_text = await self._fetch_text(
                _SINA_QUOTE_URL.format(symbols=missing_csv),
                headers=_SINA_HEADERS,
            )
            if sina_text:
                sina_quotes = parse_sina_quote_response(sina_text, now=now)
                for code, quote in sina_quotes.items():
                    result.setdefault(code, quote)

        return result

    async def get_stock_quotes(
        self,
        codes: Sequence[str],
        *,
        force_refresh: bool = False,
    ) -> dict[str, LiveQuote]:
        unique_codes = list(dict.fromkeys(code.strip() for code in codes if code and code.strip()))
        if not unique_codes:
            return {}

        now = self._current_time()
        ttl = self._effective_ttl(in_session_ttl=self._stock_ttl_seconds, now=now)
        now_mono = time.monotonic()

        resolved: dict[str, LiveQuote] = {}
        to_fetch: list[tuple[str, str]] = []

        for code in unique_codes:
            if not force_refresh:
                fresh = self._lookup_fresh_slot(code, ttl=ttl, now_mono=now_mono)
                if fresh is not None:
                    resolved[code] = _from_slot(fresh)
                    continue
            try:
                prefixed = to_prefixed_a_share_symbol(code)
            except ValueError:
                continue
            to_fetch.append((code, prefixed))

        if not to_fetch:
            return resolved

        for offset in range(0, len(to_fetch), self._batch_size):
            chunk = to_fetch[offset : offset + self._batch_size]
            batch_key = "stock:" + ",".join(code for code, _ in chunk)
            lock = self._get_lock(batch_key)
            async with lock:
                now = self._current_time()
                ttl = self._effective_ttl(in_session_ttl=self._stock_ttl_seconds, now=now)
                now_mono = time.monotonic()

                pending_chunk: list[tuple[str, str]] = []
                for code, prefixed in chunk:
                    if not force_refresh:
                        fresh = self._lookup_fresh_slot(code, ttl=ttl, now_mono=now_mono)
                        if fresh is not None:
                            resolved[code] = _from_slot(fresh)
                            continue
                    pending_chunk.append((code, prefixed))

                if not pending_chunk:
                    continue

                fetched = await self._fetch_stock_chunk(pending_chunk, now=now)
                stored_at = time.monotonic()
                for code, quote in fetched.items():
                    self._stock_quotes_store[code] = _to_slot(quote, stored_at)
                    resolved[code] = quote

        return resolved

    async def get_cached_market_quotes(self) -> tuple[int, dict[str, LiveQuote]]:
        return (
            self._market_quote_epoch,
            {code: _from_slot(slot) for code, slot in self._market_quotes_store.items()},
        )

    async def get_market_live_bundle(
        self,
        *,
        force_refresh: bool = False,
    ) -> MarketLiveQuotesBundle | None:
        now = self._current_time()
        ttl = self._effective_ttl(in_session_ttl=self._market_ttl_seconds, now=now)
        now_mono = time.monotonic()

        if (
            not force_refresh
            and self._market_bundle is not None
            and (now_mono - self._market_bundle_fetched_at) < ttl
        ):
            return self._market_bundle

        lock = self._get_lock("market:bundle")
        async with lock:
            now = self._current_time()
            ttl = self._effective_ttl(in_session_ttl=self._market_ttl_seconds, now=now)
            now_mono = time.monotonic()
            if (
                not force_refresh
                and self._market_bundle is not None
                and (now_mono - self._market_bundle_fetched_at) < ttl
            ):
                return self._market_bundle

            index_symbols_csv = ",".join(TENCENT_MARKET_INDEX_SYMBOLS)
            tencent_coro = self._fetch_text(_TENCENT_QUOTE_URL.format(symbols=index_symbols_csv))
            gold_coro = self._fetch_text(
                _SINA_QUOTE_URL.format(symbols=SINA_GOLD_SYMBOL),
                headers=_SINA_HEADERS,
            )
            tencent_text, gold_text = await asyncio.gather(tencent_coro, gold_coro)

            bundle = parse_tencent_index_quotes(tencent_text, now=now) if tencent_text else None
            if bundle is None:
                sina_idx_text = await self._fetch_text(
                    _SINA_QUOTE_URL.format(symbols=index_symbols_csv),
                    headers=_SINA_HEADERS,
                )
                if sina_idx_text:
                    bundle = parse_sina_index_quotes(sina_idx_text, now=now)

            if bundle is None:
                return self._market_bundle

            gold_quote: GoldLiveQuote | None = (
                parse_sina_gold_quote(gold_text, now=now) if gold_text else None
            )
            if gold_quote is not None:
                bundle = bundle.model_copy(
                    update={
                        "gold_price_cny": gold_quote.price_cny,
                        "gold_prev_close": gold_quote.prev_close,
                        "gold_quote_time": gold_quote.quote_time,
                        "gold_symbol": gold_quote.symbol,
                    }
                )

            self._market_bundle = bundle
            self._market_bundle_fetched_at = time.monotonic()
            return bundle

    async def refresh_all_market_quotes(
        self,
        items: Sequence[tuple[str, StockExchange]],
        *,
        now: datetime | None = None,
    ) -> int:
        deduped: list[tuple[str, str]] = []
        seen: set[str] = set()
        for code, exchange in items:
            cleaned = code.strip()
            if cleaned in seen:
                continue
            try:
                prefixed = to_prefixed_a_share_symbol(cleaned, exchange)
            except ValueError:
                continue
            seen.add(cleaned)
            deduped.append((cleaned, prefixed))

        if not deduped:
            return 0

        ref_now = to_shanghai(now) if now is not None else self._current_time()
        sem = asyncio.Semaphore(self._max_concurrency)
        chunks = [
            deduped[offset : offset + self._batch_size]
            for offset in range(0, len(deduped), self._batch_size)
        ]

        async def _run_chunk(chunk: Sequence[tuple[str, str]]) -> dict[str, LiveQuote]:
            async with sem:
                try:
                    return await self._fetch_stock_chunk(chunk, now=ref_now)
                except Exception as exc:
                    logger.warning("全市场行情分片拉取异常: %s", exc.__class__.__name__)
                    return {}
                finally:
                    await asyncio.sleep(0)

        results = await asyncio.gather(*(_run_chunk(chunk) for chunk in chunks))

        stored_at = time.monotonic()
        updated_count = 0
        next_store = dict(self._market_quotes_store)
        latest_quote_dates: list[date] = []

        for chunk_map in results:
            for code, quote in chunk_map.items():
                next_store[code] = _to_slot(quote, stored_at)
                updated_count += 1
                latest_quote_dates.append(to_shanghai(quote.quote_time).date())

        if updated_count > 0:
            self._market_quotes_store = next_store
            self._market_quote_epoch += 1
            self._last_market_poll_date = (
                max(latest_quote_dates) if latest_quote_dates else today_shanghai(ref_now)
            )

        return updated_count

    async def get_last_market_poll_date(self) -> date | None:
        return self._last_market_poll_date

    async def close(self) -> None:
        loop = asyncio.get_running_loop()
        loop_clients = _LOOP_CLIENTS.get(loop)
        if loop_clients is not None:
            client = loop_clients.pop(id(self), None)
            if client is not None and not client.is_closed:
                await client.aclose()
        loop_locks = _LOOP_LOCKS.get(loop)
        if loop_locks is not None:
            loop_locks.pop(id(self), None)
