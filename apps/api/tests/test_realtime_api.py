"""Integration and adapter tests for real-time overlay APIs, services, and fallback."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Sequence
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

from app.adapters.memory.market import default_market_overview
from app.adapters.realtime.quote_feed import CompositeLiveQuoteFeed
from app.api.deps import (
    get_alert_service,
    get_current_user,
    get_journal_service,
    get_market_service,
    get_stock_service,
)
from app.domain.engines import build_stock_snapshot
from app.domain.market_clock import SHANGHAI_TZ
from app.domain.models import (
    AlertDeliveryItem,
    AuthenticatedUser,
    CrossAssetMacroSnapshot,
    IndexQuote,
    JournalAction,
    JournalCreate,
    JournalEntryItem,
    JournalTimeCapsule,
    LiveQuote,
    MarketLiveQuotesBundle,
    MarketOverview,
    PlanTier,
    StockAnnualReport,
    StockDailyBar,
    StockDetail,
    StockDividendRecord,
    StockFactBundle,
    StockMetaRecord,
    StockPledgeSnapshot,
    StockSnapshotPayload,
    StoredNotificationConfig,
    StyleRegimeIndex,
    TriggeredAlertCandidate,
    UserEventCreate,
    WatchlistItem,
)
from app.main import create_app
from app.services.alerts import AlertScanService
from app.services.journal import JournalService
from app.services.market import MarketService
from app.services.stock import StockService


def _make_snapshot(
    code: str,
    name: str,
    *,
    as_of: date = date(2026, 12, 9),
    close: float = 100.0,
    pe_ttm: float = 18.0,
    pb: float = 2.5,
) -> StockSnapshotPayload:
    bars = [
        StockDailyBar(
            code=code,
            trade_date=date(2020 + i // 2, 1 + (i % 2) * 6, 15),
            open=50.0 + i * 4.0,
            high=51.0 + i * 4.0,
            low=49.0 + i * 4.0,
            close=50.0 + i * 4.0,
            volume=1_000_000.0,
            amount=(50.0 + i * 4.0) * 1_000_000.0,
            total_mv_yuan=(50.0 + i * 4.0) * 10e8,
            pe_ttm=10.0 + i * 1.2,
            pb=1.2 + i * 0.15,
            pcf=12.0 + i,
        )
        for i in range(10)
    ]
    bars.append(
        StockDailyBar(
            code=code,
            trade_date=as_of,
            open=close - 1.0,
            high=close + 1.0,
            low=close - 2.0,
            close=close,
            volume=1_200_000.0,
            amount=close * 1_200_000.0,
            total_mv_yuan=close * 10e8,
            pe_ttm=pe_ttm,
            pb=pb,
            pcf=16.0,
        )
    )
    reports = [
        StockAnnualReport(
            code=code,
            report_year=year,
            report_date=date(year, 12, 31),
            revenue_yuan=100e8 * (1.08 ** (year - 2020)),
            operate_cost_yuan=45e8 * (1.07 ** (year - 2020)),
            net_profit_yuan=22e8 * (1.08 ** (year - 2020)),
            deduct_net_profit_yuan=21e8 * (1.08 ** (year - 2020)),
            ocf_yuan=28e8 * (1.08 ** (year - 2020)),
            capex_yuan=4e8,
            total_assets_yuan=400e8,
            total_equity_yuan=200e8,
            parent_equity_yuan=195e8,
            monetary_funds_yuan=90e8,
            short_loan_yuan=5e8,
            long_loan_yuan=5e8,
        )
        for year in range(2020, 2026)
    ]
    dividends = [
        StockDividendRecord(
            code=code,
            report_year=year,
            report_date=date(year, 12, 31),
            plan_progress="实施",
            cash_per_10_shares=35.0,
            total_shares=10e8,
            dividend_cash_total_yuan=35e8,
        )
        for year in range(2021, 2026)
    ]
    bundle = StockFactBundle(
        code=code,
        as_of=as_of,
        daily_bars=bars,
        annual_reports=reports,
        dividends=dividends,
        repurchases=[],
        pledge=StockPledgeSnapshot(code=code, trade_date=as_of, pledge_ratio_pct=1.0),
        equity_financings=[],
        profile_industry_sw1="食品饮料",
        profile_industry_sw2="白酒",
        profile_list_date=date(2001, 8, 27),
    )
    meta = StockMetaRecord(
        code=code,
        name=name,
        exchange="SH",
        industry_sw1="食品饮料",
        industry_sw2="白酒",
        list_date=date(2001, 8, 27),
    )
    return build_stock_snapshot(meta, bundle)


def _make_base_overview(as_of: date = date(2026, 12, 9)) -> MarketOverview:
    base = default_market_overview()
    return base.model_copy(
        update={
            "as_of": as_of,
            "benchmark_indices": [
                IndexQuote(code="000300", name="沪深300", price=3900.0, change_pct=0.2)
            ],
            "cross_asset": CrossAssetMacroSnapshot(
                as_of=as_of,
                cn_10y_yield=2.1,
                gold_price_cny=605.0,
                gold_symbol="Au99.99",
                style_indices=[
                    StyleRegimeIndex(
                        code="sh000688",
                        name="科创50",
                        market="A",
                        style="tech",
                        as_of=as_of,
                        close=950.0,
                        change_1d_pct=-0.5,
                        change_5d_pct=-2.0,
                        change_20d_pct=-6.0,
                        drawdown_60d_pct=-10.0,
                    ),
                    StyleRegimeIndex(
                        code="sh000015",
                        name="上证红利",
                        market="A",
                        style="dividend",
                        as_of=as_of,
                        close=3100.0,
                        change_1d_pct=0.4,
                        change_5d_pct=1.2,
                        change_20d_pct=3.0,
                        drawdown_60d_pct=-2.0,
                    ),
                ],
            ),
        }
    )


class _FakeLiveQuoteFeed:
    def __init__(
        self,
        *,
        stock_quotes: dict[str, LiveQuote] | None = None,
        market_quotes: dict[str, LiveQuote] | None = None,
        market_bundle: MarketLiveQuotesBundle | None = None,
        quote_epoch: int = 1,
    ) -> None:
        self._stock_quotes = stock_quotes or {}
        self._market_quotes = market_quotes or {}
        self._market_bundle = market_bundle
        self._quote_epoch = quote_epoch
        self.stock_calls: list[tuple[tuple[str, ...], bool]] = []
        self.market_bundle_calls: list[bool] = []

    async def get_stock_quotes(
        self, codes: Sequence[str], *, force_refresh: bool = False
    ) -> dict[str, LiveQuote]:
        self.stock_calls.append((tuple(codes), force_refresh))
        return {code: self._stock_quotes[code] for code in codes if code in self._stock_quotes}

    async def get_cached_market_quotes(self) -> tuple[int, dict[str, LiveQuote]]:
        return self._quote_epoch, dict(self._market_quotes)

    async def get_market_live_bundle(
        self, *, force_refresh: bool = False
    ) -> MarketLiveQuotesBundle | None:
        self.market_bundle_calls.append(force_refresh)
        return self._market_bundle


class _FakeMarketRepo:
    def __init__(self, overview: MarketOverview) -> None:
        self._overview = overview

    async def overview(self) -> MarketOverview:
        return self._overview

    async def save_overview(self, snapshot: MarketOverview) -> None:
        self._overview = snapshot


class _FakeStockMetaRepo:
    def __init__(self, items: list[StockMetaRecord]) -> None:
        self._by_code = {item.code: item for item in items}

    async def upsert_many(
        self, items: Sequence[StockMetaRecord], *, deactivate_missing: bool = True
    ) -> int:
        return len(items)

    async def search(self, query: str, *, limit: int = 10) -> list[StockMetaRecord]:
        return list(self._by_code.values())[:limit]

    async def get_detail(self, code: str) -> StockDetail | None:
        item = self._by_code.get(code)
        if item is None:
            return None
        return StockDetail(**item.model_dump())

    async def get_name(self, code: str) -> str | None:
        item = self._by_code.get(code)
        return item.name if item is not None else None

    async def list_by_codes(self, codes: Sequence[str]) -> list[StockMetaRecord]:
        return [self._by_code[c] for c in codes if c in self._by_code]

    async def list_watched_codes(self, *, limit: int | None = None) -> list[str]:
        return list(self._by_code.keys())

    async def list_active_codes(self, *, limit: int | None = None) -> list[str]:
        return list(self._by_code.keys())

    async def list_codes_missing_snapshot(
        self, *, min_as_of: date | None = None, limit: int | None = None
    ) -> list[str]:
        return []


class _FakeSnapshotRepo:
    def __init__(self, snapshots: list[StockSnapshotPayload], *, summary_epoch: int = 0) -> None:
        self._by_code = {snap.code: snap for snap in snapshots}
        self._summary_epoch = summary_epoch

    async def get_snapshot(self, code: str) -> StockSnapshotPayload | None:
        return self._by_code.get(code)

    async def get_snapshots_for_compare(
        self, codes: Sequence[str]
    ) -> dict[str, StockSnapshotPayload]:
        return {code: self._by_code[code] for code in codes if code in self._by_code}

    async def list_all_snapshots(self) -> list[StockSnapshotPayload]:
        return list(self._by_code.values())

    async def save_snapshot(self, snapshot: StockSnapshotPayload) -> None:
        self._by_code[snapshot.code] = snapshot

    async def get_summary_epoch(self) -> int:
        return self._summary_epoch


async def _make_client_with_overrides(
    overrides: dict[object, object],
) -> AsyncIterator[AsyncClient]:
    app = create_app()
    for dep, provider in overrides.items():
        app.dependency_overrides[dep] = provider  # type: ignore[index]
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


async def test_composite_feed_fallback_read_time_ttl_and_gold_isolation() -> None:
    clock = [datetime(2026, 12, 10, 12, 54, 0, tzinfo=SHANGHAI_TZ)]
    requests: list[str] = []

    def _make_tencent(sym: str, code: str, px: str) -> str:
        fields = [""] * 50
        fields[0] = "1"
        fields[1] = f"股{code}"
        fields[2] = code
        fields[3] = px
        fields[4] = "100.00"
        fields[30] = "20261210125400"
        fields[32] = "5.00"
        fields[39] = "20.00"
        fields[45] = "1000.00"
        fields[46] = "3.00"
        return f'v_{sym}="{"~".join(fields)}";'

    def _make_sina_stock(sym: str, px: str) -> str:
        fields = ["0"] * 33
        fields[0] = "备源股"
        fields[1] = "100.00"
        fields[2] = "100.00"
        fields[3] = px
        fields[30] = "2026-12-10"
        fields[31] = "12:56:00"
        return f'var hq_str_{sym}="{",".join(fields)}";'

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        requests.append(url)
        if "web.sqt.gtimg.cn" in url:
            if "sh000001" in url:
                return httpx.Response(status_code=503)
            # Only return 600519 from Tencent, omit 000858 to force Sina fallback
            text = _make_tencent("sh600519", "600519", "110.00")
            return httpx.Response(status_code=200, content=text.encode("gb18030"))
        if "hq.sinajs.cn" in url:
            assert request.headers.get("referer") == "https://finance.sina.com.cn"
            if "nf_AU0" in url:
                gold = ["0"] * 20
                gold[1] = "233000"
                gold[8] = "625.80"
                gold[10] = "620.00"
                gold[17] = "2026-12-11"
                return httpx.Response(
                    status_code=200,
                    content=f'var hq_str_nf_AU0="{",".join(gold)}";'.encode("gb18030"),
                )
            if "sh000001" in url:
                idx = "\n".join(
                    [
                        _make_sina_stock("sh000001", "3360.00"),
                        _make_sina_stock("sh000300", "4020.00"),
                        _make_sina_stock("sh000015", "3180.00"),
                    ]
                )
                return httpx.Response(status_code=200, content=idx.encode("gb18030"))
            return httpx.Response(
                status_code=200,
                content=_make_sina_stock("sz000858", "145.00").encode("gb18030"),
            )
        return httpx.Response(status_code=404)

    feed = CompositeLiveQuoteFeed(
        stock_ttl_seconds=15.0,
        market_ttl_seconds=30.0,
        post_close_ttl_seconds=300.0,
        batch_size=80,
        max_concurrency=2,
        transport=httpx.MockTransport(handler),
        now_fn=lambda: clock[0],
    )
    try:
        # Concurrent singleflight calls at 12:54 (lunch break)
        q1, q2 = await asyncio.gather(
            feed.get_stock_quotes(["600519", "000858"]),
            feed.get_stock_quotes(["600519", "000858"]),
        )
        assert q1["600519"].source == "tencent"
        assert q1["000858"].source == "sina"
        assert q2["000858"].price == 145.0
        # 1 Tencent + 1 Sina fallback, deduped across concurrent callers
        assert len(requests) == 2

        # Advance past 12:55 into afternoon session: read-time TTL drops from 300s to 0.02s.
        ttl_feed = CompositeLiveQuoteFeed(
            stock_ttl_seconds=0.02,
            market_ttl_seconds=0.02,
            post_close_ttl_seconds=300.0,
            transport=httpx.MockTransport(handler),
            now_fn=lambda: clock[0],
        )
        try:
            clock[0] = datetime(2026, 12, 10, 12, 54, 0, tzinfo=SHANGHAI_TZ)
            await ttl_feed.get_stock_quotes(["600519"])
            count_before = len(requests)
            # Still at 12:54 (post_close TTL 300s): cached
            await asyncio.sleep(0.03)
            await ttl_feed.get_stock_quotes(["600519"])
            assert len(requests) == count_before
            # Enter afternoon trading session at 12:56 -> stock TTL 0.02s applies at read time!
            clock[0] = datetime(2026, 12, 10, 12, 56, 0, tzinfo=SHANGHAI_TZ)
            await ttl_feed.get_stock_quotes(["600519"])
            assert len(requests) == count_before + 1
        finally:
            await ttl_feed.close()

        clock[0] = datetime(2026, 12, 10, 12, 56, 0, tzinfo=SHANGHAI_TZ)
        q_forced = await feed.get_stock_quotes(["600519"], force_refresh=True)
        assert q_forced["600519"].price == 110.0
        assert len(requests) >= 4

        # Market bundle: Tencent index returns 503 -> Sina index fallback + nf_AU0 night gold
        bundle = await feed.get_market_live_bundle()
        assert bundle is not None
        assert bundle.source == "sina"
        assert bundle.indices["000300"].price == 4020.0
        assert bundle.gold_price_cny == 625.8
        assert bundle.gold_symbol == "AU0"
        # A-share bundle quote_time must stay 2026-12-10, NOT nf_AU0's 2026-12-11!
        assert bundle.quote_time.astimezone(SHANGHAI_TZ).date() == date(2026, 12, 10)

        # Bulk market poll
        polled = await feed.refresh_all_market_quotes([("600519", "SH"), ("000858", "SZ")])
        assert polled == 2
        epoch, cached = await feed.get_cached_market_quotes()
        assert epoch == 1
        assert set(cached.keys()) == {"600519", "000858"}
        assert await feed.get_last_market_poll_date() == date(2026, 12, 10)
    finally:
        await feed.close()


async def test_market_overview_and_discovery_realtime_routes() -> None:
    snap1 = _make_snapshot("600519", "贵州茅台", as_of=date(2026, 11, 18), close=100.0)
    snap2 = _make_snapshot("600036", "招商银行", as_of=date(2026, 11, 18), close=40.0)
    quote_dt = datetime(2026, 11, 19, 14, 30, 0, tzinfo=SHANGHAI_TZ)

    feed = _FakeLiveQuoteFeed(
        market_quotes={
            "600519": LiveQuote(
                code="600519",
                exchange="SH",
                price=112.0,
                prev_close=100.0,
                change_pct=12.0,
                pe_ttm=20.16,
                pb=2.8,
                total_mv_yuan=1120e8,
                quote_time=quote_dt,
                source="tencent",
            ),
            "600036": LiveQuote(
                code="600036",
                exchange="SH",
                price=44.0,
                prev_close=40.0,
                change_pct=10.0,
                pe_ttm=6.5,
                pb=0.95,
                total_mv_yuan=440e8,
                quote_time=quote_dt,
                source="tencent",
            ),
        },
        market_bundle=MarketLiveQuotesBundle(
            indices={
                "000001": IndexQuote(code="000001", name="上证指数", price=3410.0, change_pct=1.5),
                "000300": IndexQuote(code="000300", name="沪深300", price=4010.0, change_pct=1.8),
            },
            style_quotes={
                "sh000688": IndexQuote(code="sh000688", name="科创50", price=969.0, change_pct=2.0),
                "sh000015": IndexQuote(
                    code="sh000015", name="上证红利", price=3131.0, change_pct=1.0
                ),
            },
            gold_price_cny=628.5,
            gold_symbol="AU0",
            quote_time=quote_dt,
            source="tencent",
        ),
    )
    service = MarketService(
        _FakeMarketRepo(_make_base_overview(date(2026, 11, 18))),
        _FakeSnapshotRepo([snap1, snap2], summary_epoch=1),
        live_quote_feed=feed,
    )

    async for client in _make_client_with_overrides({get_market_service: lambda: service}):
        resp_live = await client.get("/api/market/overview", params={"refresh_quote": "true"})
        assert resp_live.status_code == 200
        body = resp_live.json()
        assert body["as_of"] == "2026-11-19"
        assert body["base_as_of"] == "2026-11-18"
        assert body["quote_status"] == "post_close"
        assert body["quote_source"] == "tencent"
        assert body["cross_asset"]["gold_price_cny"] == 628.5
        assert body["cross_asset"]["gold_symbol"] == "AU0"
        assert body["benchmark_indices"][0]["price"] == 4010.0
        assert feed.market_bundle_calls[-1] is True

        resp_off = await client.get("/api/market/overview", params={"realtime": "false"})
        assert resp_off.status_code == 200
        assert resp_off.json()["as_of"] == "2026-11-18"
        assert resp_off.json()["cross_asset"]["gold_price_cny"] == 605.0

        disc_live = await client.get("/api/market/discovery")
        assert disc_live.status_code == 200
        d_body = disc_live.json()
        assert d_body["as_of"] == "2026-11-19"
        assert d_body["quote_status"] == "post_close"
        assert d_body["live_quote_count"] == 2
        assert d_body["quote_source"] == "tencent"

        # Second cached hit should succeed with identical data
        disc_cached = await client.get("/api/market/discovery")
        assert disc_cached.status_code == 200
        assert disc_cached.json()["live_quote_count"] == 2

        disc_off = await client.get("/api/market/discovery", params={"realtime": "false"})
        assert disc_off.status_code == 200
        assert disc_off.json()["quote_status"] == "snapshot"
        assert disc_off.json()["live_quote_count"] == 0


async def test_stock_snapshot_compare_and_screener_realtime_routes() -> None:
    snap1 = _make_snapshot("600519", "贵州茅台", as_of=date(2026, 11, 18), close=100.0)
    snap2 = _make_snapshot("600036", "招商银行", as_of=date(2026, 11, 18), close=40.0)
    quote_dt = datetime(2026, 11, 19, 14, 45, 0, tzinfo=SHANGHAI_TZ)

    q1 = LiveQuote(
        code="600519",
        exchange="SH",
        price=125.0,
        prev_close=100.0,
        change_pct=25.0,
        pe_ttm=22.5,
        pb=3.12,
        total_mv_yuan=1250e8,
        quote_time=quote_dt,
        source="tencent",
    )
    q2 = LiveQuote(
        code="600036",
        exchange="SH",
        price=48.0,
        prev_close=40.0,
        change_pct=20.0,
        pe_ttm=7.2,
        pb=1.05,
        total_mv_yuan=480e8,
        quote_time=quote_dt,
        source="tencent",
    )
    feed = _FakeLiveQuoteFeed(
        stock_quotes={"600519": q1, "600036": q2},
        market_quotes={"600519": q1, "600036": q2},
    )
    metas = [
        StockMetaRecord(code="600519", name="贵州茅台", exchange="SH"),
        StockMetaRecord(code="600036", name="招商银行", exchange="SH"),
    ]
    service = StockService(
        _FakeStockMetaRepo(metas),
        _FakeSnapshotRepo([snap1, snap2], summary_epoch=1),
        live_quote_feed=feed,
    )

    async for client in _make_client_with_overrides({get_stock_service: lambda: service}):
        snap_resp = await client.get(
            "/api/stocks/600519/snapshot", params={"refresh_quote": "true"}
        )
        assert snap_resp.status_code == 200
        s_body = snap_resp.json()
        assert s_body["as_of"] == "2026-11-19"
        assert s_body["base_as_of"] == "2026-11-18"
        assert s_body["quote_status"] == "post_close"
        assert s_body["valuation"]["close"] == 125.0
        assert s_body["valuation"]["change_pct"] == 25.0
        assert feed.stock_calls[-1] == (("600519",), True)

        snap_off = await client.get("/api/stocks/600519/snapshot", params={"realtime": "false"})
        assert snap_off.status_code == 200
        assert snap_off.json()["valuation"]["close"] == 100.0
        assert snap_off.json()["as_of"] == "2026-11-18"

        cmp_resp = await client.get("/api/stocks/compare", params={"codes": "600519,600036"})
        assert cmp_resp.status_code == 200
        cmp_body = cmp_resp.json()
        assert cmp_body[0]["metrics"]["close"] == 125.0
        assert cmp_body[1]["metrics"]["close"] == 48.0
        # Single batch get_stock_quotes call for both codes
        assert feed.stock_calls[-1] == (("600519", "600036"), False)

        scr_resp = await client.get("/api/stocks/screener")
        assert scr_resp.status_code == 200
        scr_body = scr_resp.json()
        assert scr_body["quote_status"] == "post_close"
        assert scr_body["live_quote_count"] == 2
        assert scr_body["quote_source"] == "tencent"
        by_code = {item["code"]: item for item in scr_body["items"]}
        assert by_code["600519"]["close"] == 125.0
        assert by_code["600036"]["close"] == 48.0

        scr_off = await client.get("/api/stocks/screener", params={"realtime": "false"})
        assert scr_off.status_code == 200
        assert scr_off.json()["quote_status"] == "snapshot"
        assert scr_off.json()["live_quote_count"] == 0


async def test_alerts_and_journal_realtime_overlay_via_api_and_batch_scan() -> None:
    snap1 = _make_snapshot("600519", "贵州茅台", as_of=date(2026, 11, 18), close=120.0)
    snap2 = _make_snapshot("600036", "招商银行", as_of=date(2026, 11, 18), close=50.0)
    quote_dt = datetime(2026, 11, 19, 14, 50, 0, tzinfo=SHANGHAI_TZ)

    # Intraday price drop triggers target_price <= 95.0 even though base close was 120.0
    q1 = LiveQuote(
        code="600519",
        exchange="SH",
        price=92.0,
        prev_close=120.0,
        change_pct=-23.33,
        pe_ttm=13.8,
        pb=1.9,
        total_mv_yuan=920e8,
        quote_time=quote_dt,
        source="tencent",
    )
    q2 = LiveQuote(
        code="600036",
        exchange="SH",
        price=45.0,
        prev_close=50.0,
        change_pct=-10.0,
        pe_ttm=6.0,
        pb=0.9,
        total_mv_yuan=450e8,
        quote_time=quote_dt,
        source="tencent",
    )
    feed = _FakeLiveQuoteFeed(
        stock_quotes={"600519": q1, "600036": q2},
        market_bundle=MarketLiveQuotesBundle(
            indices={
                "000300": IndexQuote(code="000300", name="沪深300", price=4200.0, change_pct=5.0)
            },
            style_quotes={},
            quote_time=quote_dt,
            source="tencent",
        ),
    )

    user1 = uuid4()
    user2 = uuid4()
    now_dt = datetime(2026, 12, 9, 10, 0, tzinfo=UTC)

    class _FakeWatchlistRepo:
        def __init__(self, mapping: dict[UUID, list[WatchlistItem]]) -> None:
            self._mapping = mapping

        async def list(self, user_id: UUID) -> list[WatchlistItem]:
            return self._mapping.get(user_id, [])

        async def get(self, user_id: UUID, code: str) -> WatchlistItem | None:
            return None

        async def upsert(self, user_id: UUID, payload: object) -> WatchlistItem:
            raise NotImplementedError

        async def add_if_absent(self, user_id: UUID, payload: object) -> WatchlistItem:
            raise NotImplementedError

        async def remove(self, user_id: UUID, code: str) -> bool:
            return False

    class _FakeJournalRepo:
        def __init__(self) -> None:
            self.entries: dict[UUID, list[JournalEntryItem]] = {}
            self._next_id = 1

        async def list(
            self,
            user_id: UUID,
            *,
            code: str | None = None,
            actions: Sequence[JournalAction] | None = None,
            limit: int = 50,
        ) -> list[JournalEntryItem]:
            return list(self.entries.get(user_id, []))[:limit]

        async def list_holding_lifecycle_entries(self, user_id: UUID) -> list[JournalEntryItem]:
            return list(self.entries.get(user_id, []))

        async def create(
            self,
            user_id: UUID,
            payload: JournalCreate,
            *,
            snapshot: JournalTimeCapsule | None = None,
            audit_event: UserEventCreate | None = None,
        ) -> JournalEntryItem:
            item = JournalEntryItem(
                id=self._next_id,
                code=payload.code,
                name=payload.name,
                action=payload.action,
                reason=payload.reason,
                falsify_condition=payload.falsify_condition,
                falsify_rules=payload.falsify_rules,
                max_drawdown=payload.max_drawdown,
                emotion=payload.emotion,
                price=payload.price,
                benchmark_code=payload.benchmark_code,
                benchmark_price=payload.benchmark_price,
                snapshot=snapshot,
                created_at=now_dt,
            )
            self._next_id += 1
            self.entries.setdefault(user_id, []).append(item)
            return item

        async def remove(self, user_id: UUID, entry_id: int) -> bool:
            return False

    class _FakeSettingsRepo:
        async def get_notification_config(self, user_id: UUID) -> StoredNotificationConfig:
            return StoredNotificationConfig(in_app_enabled=True, webhook_enabled=False)

        async def save_notification_config(
            self, user_id: UUID, config: StoredNotificationConfig
        ) -> StoredNotificationConfig:
            return config

    class _FakeAlertRepo:
        def __init__(self) -> None:
            self.saved: list[AlertDeliveryItem] = []
            self._seen: set[tuple[UUID, str, str, date, str]] = set()
            self._id = 1

        async def list_alerts(self, user_id: UUID, *, limit: int = 50) -> list[AlertDeliveryItem]:
            return [item for item in self.saved][:limit]

        async def insert_alert_if_new(
            self,
            candidate: TriggeredAlertCandidate,
            *,
            channel: str,
            status: str,
            audit_event: UserEventCreate | None = None,
        ) -> tuple[AlertDeliveryItem | None, bool]:
            key = (
                candidate.user_id,
                candidate.source_type,
                candidate.code,
                candidate.trigger_date,
                candidate.rule_signature,
            )
            if key in self._seen:
                return None, False
            self._seen.add(key)
            item = AlertDeliveryItem(
                id=self._id,
                source_type=candidate.source_type,
                code=candidate.code,
                stock_name=candidate.stock_name,
                trigger_date=candidate.trigger_date,
                rule_signature=candidate.rule_signature,
                matched_conditions=candidate.matched_conditions,
                detail=candidate.detail,
                current_price=candidate.current_price,
                current_pe_percentile=candidate.current_pe_percentile,
                current_dividend_yield_pct=candidate.current_dividend_yield_pct,
                channel=channel,
                status=status,
                created_at=quote_dt,
            )
            self._id += 1
            self.saved.append(item)
            return item, True

        async def update_delivery_status(
            self, delivery_id: int, *, channel: str, status: str
        ) -> AlertDeliveryItem | None:
            return None

        async def list_users_with_alert_targets(self) -> list[UUID]:
            return [user1, user2]

    wl_repo = _FakeWatchlistRepo(
        {
            user1: [
                WatchlistItem(
                    code="600519",
                    name="贵州茅台",
                    target_price=95.0,
                    alert_enabled=True,
                    added_at=now_dt,
                    updated_at=now_dt,
                )
            ],
            user2: [
                WatchlistItem(
                    code="600036",
                    name="招商银行",
                    target_price=46.0,
                    alert_enabled=True,
                    added_at=now_dt,
                    updated_at=now_dt,
                )
            ],
        }
    )
    journal_repo = _FakeJournalRepo()
    snapshot_repo = _FakeSnapshotRepo([snap1, snap2])
    alert_service = AlertScanService(
        watchlist_repo=wl_repo,
        journal_repo=journal_repo,
        snapshot_repo=snapshot_repo,
        settings_repo=_FakeSettingsRepo(),
        alert_repo=_FakeAlertRepo(),
        live_quote_feed=feed,
    )

    # scan_all_users must batch across both users in ONE get_stock_quotes call
    batch_summary = await alert_service.scan_all_users()
    assert batch_summary.users_scanned == 2
    assert batch_summary.newly_triggered_count == 2
    assert batch_summary.as_of == date(2026, 11, 19)
    assert len(feed.stock_calls) == 1
    assert set(feed.stock_calls[0][0]) == {"600519", "600036"}

    # Re-scanning via /api/alerts/scan uses idempotent trigger_date=2026-11-19
    journal_service = JournalService(
        repository=journal_repo,
        stock_meta=_FakeStockMetaRepo(
            [StockMetaRecord(code="600519", name="贵州茅台", exchange="SH")]
        ),
        snapshot_repo=snapshot_repo,
        market_repo=_FakeMarketRepo(_make_base_overview(date(2026, 11, 18))),
        record_audit_event=False,
        live_quote_feed=feed,
    )
    auth_user = AuthenticatedUser(id=user1, plan_tier=PlanTier.PRO, token_version=1)

    async for client in _make_client_with_overrides(
        {
            get_current_user: lambda: auth_user,
            get_alert_service: lambda: alert_service,
            get_journal_service: lambda: journal_service,
        }
    ):
        scan_resp = await client.post("/api/alerts/scan")
        assert scan_resp.status_code == 200
        # Already triggered for user1 on 2026-11-19 during batch scan
        assert scan_resp.json()["matched_count"] == 1
        assert scan_resp.json()["newly_triggered_count"] == 0

        # Journal create uses live stock price (92.0) and live 000300 benchmark (4200.0)
        create_resp = await client.post(
            "/api/journal",
            json={
                "code": "600519",
                "action": "buy",
                "reason": "低估值击球区买入",
                "falsify_condition": "ROE < 15%",
            },
        )
        assert create_resp.status_code == 201
        created = create_resp.json()
        assert created["price"] == 92.0
        assert created["benchmark_price"] == 4200.0
        assert created["snapshot"]["as_of"] == "2026-11-19"
        assert created["snapshot"]["benchmark_as_of"] == "2026-11-19"

        # Seed an earlier entry with lower price & benchmark to verify ledger live return
        await journal_repo.create(
            user1,
            JournalCreate(
                code="600519",
                name="贵州茅台",
                action=JournalAction.BUY,
                reason="历史建仓",
                falsify_condition="基本面恶化",
                price=80.0,
                benchmark_code="000300",
                benchmark_price=4000.0,
            ),
        )
        ledger_resp = await client.get("/api/journal/ledger")
        assert ledger_resp.status_code == 200
        ledger_body = ledger_resp.json()
        assert ledger_body["current_benchmark_price"] == 4200.0
        assert ledger_body["benchmark_as_of"] == "2026-11-19"
        item_80 = next(item for item in ledger_body["items"] if item["entry_price"] == 80.0)
        assert item_80["current_price"] == 92.0
        assert item_80["stock_return_pct"] == 15.0
        assert item_80["benchmark_return_pct"] == 5.0
        assert item_80["excess_return_pct"] == 10.0


async def test_scheduler_skips_outside_session_and_polls_in_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from contextlib import asynccontextmanager

    from app.api import realtime as realtime_mod
    from app.api.realtime import RealtimeBackgroundScheduler

    clock = [datetime(2026, 12, 12, 10, 0, 0, tzinfo=SHANGHAI_TZ)]  # Saturday

    class _DummySession:
        async def rollback(self) -> None:
            return None

    @asynccontextmanager
    async def _fake_session_local() -> AsyncIterator[_DummySession]:
        yield _DummySession()

    class _FakeMetaRepo:
        def __init__(self, _session: object) -> None:
            pass

        async def list_active_code_exchanges(self) -> list[tuple[str, str]]:
            return [("600519", "SH")]

    class _FakeSchedulerMarketRepo:
        def __init__(self, _session: object) -> None:
            pass

        async def overview(self) -> MarketOverview:
            return _make_base_overview(date(2026, 12, 9))

    monkeypatch.setattr(realtime_mod, "AsyncSessionLocal", _fake_session_local)
    monkeypatch.setattr(realtime_mod, "PostgresStockMetaRepository", _FakeMetaRepo)
    monkeypatch.setattr(realtime_mod, "PostgresMarketRepository", _FakeSchedulerMarketRepo)

    def _handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        fields = [""] * 50
        fields[0] = "1"
        fields[1] = "测试"
        fields[2] = "600519"
        fields[3] = "110.00"
        fields[4] = "100.00"
        fields[30] = "20261210100000"
        fields[32] = "10.00"
        if "sh000001" in url:
            fields[2] = "000001"
            return httpx.Response(
                status_code=200,
                content=f'v_sh000001="{"~".join(fields)}";'.encode("gb18030"),
            )
        return httpx.Response(
            status_code=200,
            content=f'v_sh600519="{"~".join(fields)}";'.encode("gb18030"),
        )

    feed = CompositeLiveQuoteFeed(
        transport=httpx.MockTransport(_handler),
        now_fn=lambda: clock[0],
    )
    scheduler = RealtimeBackgroundScheduler(feed, now_fn=lambda: clock[0])
    try:
        # Weekend: bulk poll and alert scan both skip cleanly
        assert await scheduler.run_bulk_poll_once() == 0
        assert await scheduler.run_alert_scan_once() == 0

        # Weekday morning session: bulk poll refreshes active symbols
        clock[0] = datetime(2026, 12, 10, 10, 0, 0, tzinfo=SHANGHAI_TZ)
        polled = await scheduler.run_bulk_poll_once()
        assert polled == 1
        epoch, cached = await feed.get_cached_market_quotes()
        assert epoch == 1
        assert "600519" in cached

        # Start and stop background loops cleanly
        scheduler.start()
        await scheduler.stop()
    finally:
        await feed.close()
