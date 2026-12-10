"""Unit tests for real-time overlay math, quantile anchors, and fast slim parsing."""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from app.adapters.postgres import snapshot as snapshot_adapter
from app.adapters.postgres.snapshot import PostgresStockSnapshotRepository
from app.domain.engines import (
    apply_live_quote_to_snapshot,
    apply_live_quotes_to_overview,
    build_market_discovery_board,
    build_stock_snapshot,
    recompute_reverse_dcf_for_market_cap,
    snapshot_to_screener_item,
)
from app.domain.market_clock import SHANGHAI_TZ
from app.domain.market_math import (
    build_market_overview,
    compute_market_temperature,
    compute_quantile_anchors,
    interpolate_percentile_from_quantiles,
)
from app.domain.models import (
    CrossAssetMacroSnapshot,
    IndexDailyRow,
    IndexQuote,
    IndustryFlow,
    LiveQuote,
    MacroRateRow,
    MarketFeedBundle,
    MarketLiveQuotesBundle,
    StockAnnualReport,
    StockDailyBar,
    StockDividendRecord,
    StockFactBundle,
    StockMetaRecord,
    StockSnapshotPayload,
    StyleRegimeIndex,
)
from app.settings import settings


def _make_sample_bundle(
    code: str,
    as_of: date,
    *,
    is_financial: bool = False,
) -> StockFactBundle:
    bars: list[StockDailyBar] = []
    for i in range(12):
        trade_d = date(2020 + i // 2, 1 + (i % 2) * 6, 15)
        if trade_d >= as_of:
            continue
        close = 50.0 + i * 5.0
        bars.append(
            StockDailyBar(
                code=code,
                trade_date=trade_d,
                open=close - 1.0,
                high=close + 1.0,
                low=close - 2.0,
                close=close,
                volume=1_000_000.0,
                amount=close * 1_000_000.0,
                total_mv_yuan=close * 10e8,
                pe_ttm=10.0 + i * 1.5,
                pb=1.0 + i * 0.2,
                pcf=12.0 + i,
            )
        )
    bars.append(
        StockDailyBar(
            code=code,
            trade_date=as_of,
            open=99.0,
            high=101.0,
            low=98.0,
            close=100.0,
            volume=1_200_000.0,
            amount=120_000_000.0,
            total_mv_yuan=1_000e8,
            pe_ttm=18.0,
            pb=2.5,
            pcf=16.0,
        )
    )

    reports = [
        StockAnnualReport(
            code=code,
            report_year=year,
            report_date=date(year, 12, 31),
            revenue_yuan=100e8 * (1.08 ** (year - 2020)),
            operate_cost_yuan=None if is_financial else 50e8 * (1.07 ** (year - 2020)),
            net_profit_yuan=20e8 * (1.08 ** (year - 2020)),
            deduct_net_profit_yuan=19e8 * (1.08 ** (year - 2020)),
            ocf_yuan=-10e8 if is_financial else 45e8 * (1.08 ** (year - 2020)),
            capex_yuan=1e8 if is_financial else 4e8,
            total_assets_yuan=500e8,
            total_equity_yuan=180e8,
            parent_equity_yuan=175e8,
            monetary_funds_yuan=80e8,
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
            cash_per_10_shares=8.0,
            total_shares=10e8,
            dividend_cash_total_yuan=35e8,
        )
        for year in range(2021, 2026)
    ]
    return StockFactBundle(
        code=code,
        as_of=as_of,
        daily_bars=bars,
        annual_reports=reports,
        dividends=dividends,
        repurchases=[],
        equity_financings=[],
    )


def _to_slim(snapshot: StockSnapshotPayload) -> StockSnapshotPayload:
    return snapshot.model_copy(
        update={
            "annual_trends": [],
            "formula_notes": {},
            "valuation": snapshot.valuation.model_copy(update={"history": []}),
            "financial_ct": snapshot.financial_ct.model_copy(update={"checks": []}),
            "shareholder_return": snapshot.shareholder_return.model_copy(update={"series": []}),
            "reverse_dcf": snapshot.reverse_dcf.model_copy(update={"sensitivity": []}),
            "moat": snapshot.moat.model_copy(update={"dimensions": []}),
            "forensics": (
                snapshot.forensics.model_copy(
                    update={
                        "findings": [],
                        "annual_decomposition": [],
                        "dupont_series": [],
                    }
                )
                if snapshot.forensics is not None
                else None
            ),
        }
    )


def test_quantile_anchors_and_flat_segment_interpolation() -> None:
    anchors = compute_quantile_anchors([10.0, 20.0, 30.0, 40.0, 50.0, -5.0, float("nan")])
    assert anchors is not None
    assert len(anchors) == 11
    assert anchors[0] == 10.0
    assert anchors[-1] == 50.0

    assert interpolate_percentile_from_quantiles(anchors, 5.0) == 0.0
    assert interpolate_percentile_from_quantiles(anchors, 50.0) == 100.0
    assert interpolate_percentile_from_quantiles(anchors, 30.0) == 50.0

    flat = [10.0, 20.0, 20.0, 20.0, 30.0]
    assert interpolate_percentile_from_quantiles(flat, 20.0) == 25.0
    # Unordered/flat edge guard never divides by zero
    assert interpolate_percentile_from_quantiles([10.0, 25.0, 25.0, 30.0], 25.0) == 33.3
    assert interpolate_percentile_from_quantiles([10.0, 10.0, 10.0], 10.0) == 0.0


def test_overlay_snapshot_full_and_slim_parity_non_financial_and_financial() -> None:
    base_date = date(2026, 11, 19)
    now = datetime(2026, 11, 20, 10, 30, tzinfo=SHANGHAI_TZ)

    for code, industry, is_fin in [
        ("600519", "食品饮料", False),
        ("600036", "银行", True),
    ]:
        meta = StockMetaRecord(
            code=code,
            name="测试标的",
            exchange="SH",
            industry_sw1=industry,
        )
        full = build_stock_snapshot(
            meta,
            _make_sample_bundle(code, base_date, is_financial=is_fin),
            generated_at=datetime(2026, 11, 19, 18, 0, tzinfo=UTC),
        )
        slim = _to_slim(full)
        assert full.shareholder_return.recent_div_years == 5
        assert full.valuation.pe_quantiles_10y is not None

        quote = LiveQuote(
            code=code,
            exchange="SH",
            price=120.0,
            prev_close=100.0,
            change_pct=20.0,
            pe_ttm=28.0,
            pb=3.4,
            total_mv_yuan=1_200e8,
            quote_time=now,
            source="tencent",
        )

        overlaid_full = apply_live_quote_to_snapshot(full, quote, now=now)
        overlaid_slim = apply_live_quote_to_snapshot(
            slim, quote, now=now, include_sensitivity=False
        )

        # Base snapshot object must remain untouched
        assert full.as_of == base_date
        assert full.valuation.close == 100.0

        assert overlaid_full.quote_status == "live"
        assert overlaid_full.base_as_of == base_date
        assert overlaid_full.as_of == date(2026, 11, 20)
        assert overlaid_full.valuation.change_pct == 20.0
        assert overlaid_full.valuation.history[-1].trade_date == date(2026, 11, 20)
        assert overlaid_slim.valuation.history == []
        assert overlaid_slim.reverse_dcf.sensitivity == []

        assert overlaid_full.valuation.pe_percentile_5y == overlaid_slim.valuation.pe_percentile_5y
        assert (
            overlaid_full.valuation.pe_percentile_10y == overlaid_slim.valuation.pe_percentile_10y
        )
        assert (
            overlaid_full.valuation.pb_percentile_10y == overlaid_slim.valuation.pb_percentile_10y
        )
        assert (
            overlaid_full.valuation.dividend_yield_pct == overlaid_slim.valuation.dividend_yield_pct
        )
        assert overlaid_full.valuation.graham_number == overlaid_slim.valuation.graham_number
        assert overlaid_full.valuation.peg == overlaid_slim.valuation.peg
        assert (
            overlaid_full.reverse_dcf.implied_fcf_cagr_pct
            == overlaid_slim.reverse_dcf.implied_fcf_cagr_pct
        )
        assert overlaid_full.reverse_dcf.solvable == overlaid_slim.reverse_dcf.solvable
        assert overlaid_full.radar == overlaid_slim.radar
        assert overlaid_full.peer_metrics == overlaid_slim.peer_metrics
        if is_fin:
            assert overlaid_full.peer_metrics.net_cash_to_mv_pct is None
            assert overlaid_full.reverse_dcf.solvable is False


def test_overlay_clears_percentiles_on_non_positive_pe_pb_and_updates_screener_discovery() -> None:
    base_date = date(2026, 11, 19)
    now = datetime(2026, 11, 20, 14, 0, tzinfo=SHANGHAI_TZ)
    meta = StockMetaRecord(code="000001", name="平安示例", exchange="SZ", industry_sw1="食品饮料")
    snap = build_stock_snapshot(meta, _make_sample_bundle("000001", base_date))

    neg_quote = LiveQuote(
        code="000001",
        exchange="SZ",
        price=110.0,
        prev_close=100.0,
        pe_ttm=-12.5,
        pb=2.75,
        total_mv_yuan=1_100e8,
        quote_time=now,
    )
    overlaid = apply_live_quote_to_snapshot(snap, neg_quote, now=now)
    assert overlaid.valuation.pe_ttm == -12.5
    assert overlaid.valuation.pe_percentile_5y is None
    assert overlaid.valuation.pe_percentile_10y is None
    assert overlaid.valuation.graham_number is None
    assert overlaid.valuation.peg is None
    assert overlaid.valuation.change_pct == 10.0

    screener_item = snapshot_to_screener_item(overlaid)
    assert screener_item.change_pct == 10.0

    macro_history = [
        MacroRateRow(
            trade_date=date(2020 + i, 6, 15),
            cn_10y_bond_yield=2.2,
            market_pe_median=20.0 + i * 2.0,
        )
        for i in range(7)
    ]
    overview = build_market_overview(
        MarketFeedBundle(
            as_of=base_date,
            indices=[IndexQuote(code="000001", name="上证指数", price=3300.0, change_pct=0.2)],
            hot_industries=[IndustryFlow(name="食品饮料", change_pct=1.0, net_inflow=1e8)],
            stock_list=[meta],
            trade_calendar=[],
            index_daily=[
                IndexDailyRow(code="000300", trade_date=base_date, close=4000.0, change_pct=0.1)
            ],
            macro_rates=macro_history,
        ),
        macro_history,
    )
    board = build_market_discovery_board(overview, [overlaid])
    assert board.candidate_buckets.dividend_fortresses
    assert board.candidate_buckets.dividend_fortresses[0].change_pct == 10.0


def test_recompute_reverse_dcf_without_sensitivity() -> None:
    meta = StockMetaRecord(code="600519", name="茅台示例", exchange="SH", industry_sw1="食品饮料")
    snap = build_stock_snapshot(meta, _make_sample_bundle("600519", date(2026, 11, 19)))
    recomputed = recompute_reverse_dcf_for_market_cap(
        snap.reverse_dcf,
        market_cap_yuan=1_100e8,
        is_financial=False,
        include_sensitivity=False,
    )
    assert recomputed.sensitivity == []
    assert recomputed.market_cap_yuan == 1_100e8
    assert recomputed.solvable is True
    assert recomputed.implied_fcf_cagr_pct is not None


def test_apply_live_quotes_to_overview_gold_guard_and_temperature() -> None:
    base_date = date(2026, 11, 19)
    macro_history = [
        MacroRateRow(
            trade_date=date(2017 + i, 6, 15),
            cn_10y_bond_yield=2.2,
            market_pe_median=18.0 + i * 1.5,
        )
        for i in range(10)
    ]
    temp = compute_market_temperature(base_date, macro_history)
    assert temp.pe_quantiles_10y is not None

    overview = build_market_overview(
        MarketFeedBundle(
            as_of=base_date,
            indices=[IndexQuote(code="000001", name="上证指数", price=3300.0, change_pct=0.0)],
            hot_industries=[],
            stock_list=[],
            trade_calendar=[],
            index_daily=[
                IndexDailyRow(code="000300", trade_date=base_date, close=4000.0, change_pct=0.0)
            ],
            macro_rates=macro_history,
            cross_asset=CrossAssetMacroSnapshot(
                as_of=base_date,
                gold_price_cny=600.0,
                gold_symbol="Au99.99",
                style_indices=[
                    StyleRegimeIndex(
                        code="sh000688",
                        name="科创50",
                        market="A",
                        style="tech",
                        as_of=base_date,
                        close=1000.0,
                        change_1d_pct=0.5,
                        change_5d_pct=2.0,
                        change_20d_pct=5.0,
                        drawdown_60d_pct=-4.0,
                    )
                ],
            ),
        ),
        macro_history,
    )

    now = datetime(2026, 11, 20, 14, 30, tzinfo=SHANGHAI_TZ)
    # Gold night-session date is D+3 (2026-11-23), must NEVER overwrite overview.as_of
    bundle = MarketLiveQuotesBundle(
        indices={
            "000001": IndexQuote(code="000001", name="上证指数", price=3366.0, change_pct=2.0),
            "000300": IndexQuote(code="000300", name="沪深300", price=4080.0, change_pct=2.0),
        },
        style_quotes={
            "sh000688": IndexQuote(code="sh000688", name="科创50", price=1020.0, change_pct=2.0)
        },
        gold_price_cny=625.5,
        gold_symbol="AU0",
        gold_quote_time=datetime(2026, 11, 23, 1, 0, tzinfo=SHANGHAI_TZ),
        quote_time=now,
        source="tencent",
    )
    market_quotes = {
        f"{i:06d}": LiveQuote(
            code=f"{i:06d}",
            exchange="SH",
            price=10.0,
            pe_ttm=25.0 + (i % 10),
            quote_time=now,
        )
        for i in range(2100)
    }

    updated = apply_live_quotes_to_overview(overview, bundle, market_quotes=market_quotes, now=now)
    assert updated.as_of == date(2026, 11, 20)
    assert updated.base_as_of == base_date
    assert updated.quote_status == "live"
    assert updated.indices[0].price == 3366.0
    assert updated.benchmark_indices[0].price == 4080.0
    assert updated.cross_asset is not None
    assert updated.cross_asset.gold_price_cny == 625.5
    assert updated.cross_asset.gold_symbol == "AU0"
    assert updated.cross_asset.style_indices[0].change_5d_pct == 4.04
    assert updated.cross_asset.style_indices[0].drawdown_60d_pct == -2.08
    assert updated.temperature.pe_median == 29.5
    assert updated.temperature.pe_percentile != overview.temperature.pe_percentile


async def test_fast_parser_handles_new_fields_and_summary_epochs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base_date = date(2026, 11, 19)
    now = datetime(2026, 11, 20, 10, 30, tzinfo=SHANGHAI_TZ)
    meta = StockMetaRecord(code="600519", name="贵州茅台", exchange="SH", industry_sw1="食品饮料")
    full = build_stock_snapshot(meta, _make_sample_bundle("600519", base_date))
    overlaid = apply_live_quote_to_snapshot(
        full,
        LiveQuote(
            code="600519",
            exchange="SH",
            price=110.0,
            prev_close=100.0,
            change_pct=10.0,
            pe_ttm=20.0,
            pb=2.8,
            total_mv_yuan=1_100e8,
            quote_time=now,
        ),
        now=now,
    )
    slim_raw: dict[str, Any] = overlaid.model_dump(mode="json")
    slim_raw["annual_trends"] = []
    slim_raw["formula_notes"] = {}
    slim_raw["valuation"]["history"] = []
    slim_raw["financial_ct"]["checks"] = []
    slim_raw["shareholder_return"]["series"] = []
    slim_raw["reverse_dcf"]["sensitivity"] = []
    slim_raw["moat"]["dimensions"] = []
    assert slim_raw["forensics"] is not None
    slim_raw["forensics"].pop("annual_decomposition", None)
    slim_raw["forensics"].pop("dupont_series", None)
    slim_raw["forensics"].pop("findings", None)

    parsed = snapshot_adapter._parse_slim_snapshot_fast(slim_raw, len(overlaid.annual_trends))
    assert parsed.base_as_of == base_date
    assert parsed.quote_status == "live"
    assert parsed.quote_source == "tencent"
    assert parsed.valuation.change_pct == 10.0
    assert parsed.valuation.pe_quantiles_5y == overlaid.valuation.pe_quantiles_5y
    assert parsed.valuation.pe_quantiles_10y == overlaid.valuation.pe_quantiles_10y
    assert parsed.valuation.pb_quantiles_10y == overlaid.valuation.pb_quantiles_10y
    assert parsed.shareholder_return.recent_div_years == 5
    assert parsed.peer_metrics.change_pct == 10.0

    # Verify _SUMMARY_EPOCHS bumps on cold load, SWR background refresh, and save_snapshot
    app_bind = object()
    monkeypatch.setattr(snapshot_adapter, "db_engine", app_bind)
    monkeypatch.setattr(settings, "snapshot_summary_cache_ttl_seconds", 60.0)
    bind_key = id(app_bind)

    class _FakeScalars:
        def __init__(self, rows: list[Any]) -> None:
            self._rows = rows

        def all(self) -> list[Any]:
            return self._rows

    payload_json = full.model_dump(mode="json")

    class _FakeSession:
        bind = app_bind

        async def scalars(self, _stmt: Any) -> _FakeScalars:
            return _FakeScalars([SimpleNamespace(payload=payload_json)])

        async def execute(self, _stmt: Any) -> None:
            return None

        async def commit(self) -> None:
            return None

    class _BgSessionCtx:
        async def __aenter__(self) -> _FakeSession:
            return _FakeSession()

        async def __aexit__(self, *_args: object) -> None:
            return None

    monkeypatch.setattr(snapshot_adapter, "AsyncSessionLocal", lambda: _BgSessionCtx())

    repo = PostgresStockSnapshotRepository(_FakeSession())  # type: ignore[arg-type]
    assert await repo.get_summary_epoch() == 0

    await repo.list_all_snapshots()
    epoch_after_cold = await repo.get_summary_epoch()
    assert epoch_after_cold == 1

    # Expire cache to trigger SWR background refresh
    snapshot_adapter._SUMMARY_CACHE[bind_key] = (
        time.monotonic() - 1.0,
        snapshot_adapter._SUMMARY_CACHE[bind_key][1],
    )
    await repo.list_all_snapshots()
    refresh_task = snapshot_adapter._SUMMARY_REFRESH_TASKS[asyncio.get_running_loop()][bind_key]
    await refresh_task
    epoch_after_swr = await repo.get_summary_epoch()
    assert epoch_after_swr == 2

    await repo.save_snapshot(full)
    epoch_after_save = await repo.get_summary_epoch()
    assert epoch_after_save == 3

    assert parsed.quote_updated_at is not None
    assert (
        abs((parsed.quote_updated_at - now).total_seconds()) < timedelta(seconds=1).total_seconds()
    )
