"""Pure in-memory real-time price and valuation overlay engine."""

from __future__ import annotations

import math
import statistics
from collections.abc import Mapping
from datetime import date, datetime

from app.domain.engines.reverse_dcf import recompute_reverse_dcf_for_market_cap
from app.domain.engines.screener import is_financial_institution_from_snapshot
from app.domain.engines.snapshot_builder import (
    compute_financial_cashflow_resilience_score,
    compute_graham_metrics,
    compute_peg_metric,
    compute_radar_total_score,
    compute_valuation_margin_score,
    refresh_dynamic_bear_cases,
)
from app.domain.market_clock import classify_quote_freshness, to_shanghai
from app.domain.market_math import interpolate_percentile_from_quantiles, score_market_temperature
from app.domain.models import (
    CrossAssetMacroSnapshot,
    IndexQuote,
    LiveQuote,
    MarketLiveQuotesBundle,
    MarketOverview,
    StockSnapshotPayload,
    StyleRegimeIndex,
    ValuationHistoryPoint,
)

_MAX_VALUATION_HISTORY_POINTS = 260
_MIN_MARKET_PE_SAMPLES = 2000


def _positive_finite(value: float | None) -> float | None:
    if value is None or not math.isfinite(value) or value <= 0:
        return None
    return float(value)


def _resolve_change_pct(quote: LiveQuote) -> float | None:
    if quote.change_pct is not None and math.isfinite(quote.change_pct):
        return round(quote.change_pct, 2)
    if quote.prev_close is not None and math.isfinite(quote.prev_close) and quote.prev_close > 0:
        return round(((quote.price / quote.prev_close) - 1.0) * 100.0, 2)
    return None


def _overlay_valuation_history(
    history: list[ValuationHistoryPoint],
    *,
    quote_date: date,
    close: float,
    pe_ttm: float | None,
    pb: float | None,
    total_mv_yuan: float | None,
) -> list[ValuationHistoryPoint]:
    if not history:
        return []
    point = ValuationHistoryPoint(
        trade_date=quote_date,
        close=close,
        pe_ttm=pe_ttm,
        pb=pb,
        total_mv_yuan=total_mv_yuan,
    )
    last_date = history[-1].trade_date
    if last_date == quote_date:
        return [*history[:-1], point]
    if last_date < quote_date:
        updated = [*history, point]
        return updated[-_MAX_VALUATION_HISTORY_POINTS:]
    return list(history)


def apply_live_quote_to_snapshot(
    snapshot: StockSnapshotPayload,
    quote: LiveQuote | None,
    *,
    now: datetime | None = None,
    include_sensitivity: bool = True,
    allow_same_day_update: bool = True,
) -> StockSnapshotPayload:
    """Return a newly copied snapshot overlaid with a live/post-close quote, or unchanged."""
    if quote is None or not math.isfinite(quote.price) or quote.price <= 0:
        return snapshot

    base_as_of = snapshot.base_as_of or snapshot.as_of
    freshness = classify_quote_freshness(base_as_of, quote.quote_time, now)
    quote_date = to_shanghai(quote.quote_time).date()
    if freshness == "snapshot" or (not allow_same_day_update and quote_date <= base_as_of):
        return snapshot

    val = snapshot.valuation
    pm = snapshot.peer_metrics
    sr = snapshot.shareholder_return

    base_close = _positive_finite(val.close) or _positive_finite(pm.close)
    base_mv = _positive_finite(val.total_mv_yuan) or _positive_finite(pm.total_mv_yuan)
    base_pe = val.pe_ttm if val.pe_ttm is not None and math.isfinite(val.pe_ttm) else pm.pe_ttm
    base_pb = val.pb if val.pb is not None and math.isfinite(val.pb) else pm.pb

    live_close = round(quote.price, 2)
    live_change_pct = _resolve_change_pct(quote)
    price_ratio = (quote.price / base_close) if base_close is not None else None

    raw_quote_mv = _positive_finite(quote.total_mv_yuan)
    if raw_quote_mv is not None:
        live_mv: float | None = round(raw_quote_mv, 2)
    elif base_mv is not None and price_ratio is not None:
        live_mv = round(base_mv * price_ratio, 2)
    else:
        live_mv = base_mv

    mv_ratio = (
        (live_mv / base_mv)
        if live_mv is not None and base_mv is not None and base_mv > 0
        else price_ratio
    )

    if quote.pe_ttm is not None and math.isfinite(quote.pe_ttm) and quote.pe_ttm != 0:
        live_pe: float | None = round(quote.pe_ttm, 2)
    elif base_pe is not None and math.isfinite(base_pe) and mv_ratio is not None:
        live_pe = round(base_pe * mv_ratio, 2)
    else:
        live_pe = None

    if quote.pb is not None and math.isfinite(quote.pb) and quote.pb > 0:
        live_pb: float | None = round(quote.pb, 2)
    elif base_pb is not None and math.isfinite(base_pb) and base_pb > 0 and mv_ratio is not None:
        live_pb = round(base_pb * mv_ratio, 2)
    else:
        live_pb = None

    if live_pe is not None and live_pe > 0:
        pe_pct_5y = (
            interpolate_percentile_from_quantiles(val.pe_quantiles_5y, live_pe)
            if val.pe_quantiles_5y
            else val.pe_percentile_5y
        )
        base_pe_pct_10y = (
            val.pe_percentile_10y if val.pe_percentile_10y is not None else pm.pe_percentile_10y
        )
        pe_pct_10y = (
            interpolate_percentile_from_quantiles(val.pe_quantiles_10y, live_pe)
            if val.pe_quantiles_10y
            else base_pe_pct_10y
        )
    else:
        pe_pct_5y = None
        pe_pct_10y = None

    if live_pb is not None and live_pb > 0:
        pb_pct_10y = (
            interpolate_percentile_from_quantiles(val.pb_quantiles_10y, live_pb)
            if val.pb_quantiles_10y
            else val.pb_percentile_10y
        )
    else:
        pb_pct_10y = None

    scale_down_ratio: float | None = None
    if base_mv is not None and live_mv is not None and live_mv > 0:
        scale_down_ratio = base_mv / live_mv
    elif base_close is not None and quote.price > 0:
        scale_down_ratio = base_close / quote.price

    base_div_yield = (
        val.dividend_yield_pct
        if val.dividend_yield_pct is not None
        else sr.current_dividend_yield_pct
    )
    if (
        base_div_yield is not None
        and math.isfinite(base_div_yield)
        and scale_down_ratio is not None
    ):
        live_div_yield: float | None = round(base_div_yield * scale_down_ratio, 2)
    else:
        live_div_yield = base_div_yield

    graham_number, graham_margin_pct = compute_graham_metrics(live_close, live_pe, live_pb)
    peg = compute_peg_metric(live_pe, snapshot.growth)
    new_history = _overlay_valuation_history(
        val.history,
        quote_date=quote_date,
        close=live_close,
        pe_ttm=live_pe,
        pb=live_pb,
        total_mv_yuan=live_mv,
    )

    new_val = val.model_copy(
        update={
            "latest_trade_date": quote_date,
            "close": live_close,
            "change_pct": live_change_pct,
            "total_mv_yuan": live_mv,
            "pe_ttm": live_pe,
            "pe_percentile_5y": pe_pct_5y,
            "pe_percentile_10y": pe_pct_10y,
            "pb": live_pb,
            "pb_percentile_10y": pb_pct_10y,
            "dividend_yield_pct": live_div_yield,
            "graham_number": graham_number,
            "graham_margin_pct": graham_margin_pct,
            "peg": peg,
            "history": new_history,
        }
    )
    new_sr = sr.model_copy(update={"current_dividend_yield_pct": live_div_yield})

    is_financial = is_financial_institution_from_snapshot(snapshot)
    new_dcf = recompute_reverse_dcf_for_market_cap(
        snapshot.reverse_dcf,
        market_cap_yuan=live_mv,
        is_financial=is_financial,
        include_sensitivity=include_sensitivity,
    )

    valuation_margin = compute_valuation_margin_score(
        new_val,
        new_dcf,
        is_financial=is_financial,
    )
    if is_financial:
        recent_div_years = (
            sr.recent_div_years
            if sr.recent_div_years is not None
            else (sum(1 for pt in sr.series[-5:] if pt.dividend_yuan > 0) if sr.series else None)
        )
        if recent_div_years is not None:
            cashflow_quality = compute_financial_cashflow_resilience_score(
                dividend_yield_pct=new_val.dividend_yield_pct,
                recent_div_years=recent_div_years,
                total_dividend_yuan=sr.total_dividend_yuan,
                roe_10y_min_pct=snapshot.moat.roe_10y_min_pct,
                net_return_yuan=sr.net_return_yuan,
            )
        else:
            old_yield_adj = (
                min(18.0, (base_div_yield / 4.0) * 15.0)
                if base_div_yield is not None and base_div_yield > 0
                else 0.0
            )
            new_yield_adj = (
                min(18.0, (live_div_yield / 4.0) * 15.0)
                if live_div_yield is not None and live_div_yield > 0
                else 0.0
            )
            cashflow_quality = max(
                25,
                min(95, round(snapshot.radar.cashflow_quality + (new_yield_adj - old_yield_adj))),
            )
    else:
        cashflow_quality = snapshot.radar.cashflow_quality

    total_score = compute_radar_total_score(
        profitability=snapshot.radar.profitability,
        moat=snapshot.radar.moat,
        balance_sheet=snapshot.radar.balance_sheet,
        cashflow_quality=cashflow_quality,
        valuation_margin=valuation_margin,
        red_count=snapshot.financial_ct.red_count,
    )
    bear_cases = refresh_dynamic_bear_cases(
        snapshot.radar.bear_cases,
        valuation=new_val,
        reverse_dcf=new_dcf,
        financial_ct=snapshot.financial_ct,
        shareholder_return=new_sr,
        growth=snapshot.growth,
        forensics=snapshot.forensics,
        is_financial=is_financial,
    )
    new_radar = snapshot.radar.model_copy(
        update={
            "cashflow_quality": cashflow_quality,
            "valuation_margin": valuation_margin,
            "total_score": total_score,
            "bear_cases": bear_cases,
        }
    )

    net_cash_to_mv_pct: float | None = None
    if (
        not is_financial
        and new_dcf.net_cash_yuan is not None
        and live_mv is not None
        and live_mv > 0
    ):
        net_cash_to_mv_pct = round((new_dcf.net_cash_yuan / live_mv) * 100.0, 2)

    if (
        pm.shareholder_yield_pct is not None
        and math.isfinite(pm.shareholder_yield_pct)
        and scale_down_ratio is not None
    ):
        shareholder_yield_pct: float | None = round(pm.shareholder_yield_pct * scale_down_ratio, 2)
    else:
        shareholder_yield_pct = pm.shareholder_yield_pct

    new_pm = pm.model_copy(
        update={
            "as_of": quote_date,
            "close": live_close,
            "change_pct": live_change_pct,
            "total_mv_yuan": live_mv,
            "pe_ttm": live_pe,
            "pe_percentile_10y": pe_pct_10y,
            "pb": live_pb,
            "net_cash_to_mv_pct": net_cash_to_mv_pct,
            "shareholder_yield_pct": shareholder_yield_pct,
            "implied_fcf_cagr_pct": new_dcf.implied_fcf_cagr_pct,
            "total_score": total_score,
        }
    )

    return snapshot.model_copy(
        update={
            "as_of": quote_date,
            "base_as_of": base_as_of,
            "quote_status": freshness,
            "quote_updated_at": quote.quote_time,
            "quote_source": quote.source,
            "valuation": new_val,
            "reverse_dcf": new_dcf,
            "shareholder_return": new_sr,
            "radar": new_radar,
            "peer_metrics": new_pm,
        }
    )


def _overlay_index_list(
    indices: list[IndexQuote],
    live_map: Mapping[str, IndexQuote],
) -> list[IndexQuote]:
    if not live_map:
        return list(indices)
    updated: list[IndexQuote] = []
    for item in indices:
        live = live_map.get(item.code)
        if live is not None and math.isfinite(live.price) and live.price > 0:
            updated.append(
                item.model_copy(
                    update={
                        "price": round(live.price, 2),
                        "change_pct": round(live.change_pct, 2),
                    }
                )
            )
        else:
            updated.append(item)
    return updated


def _overlay_style_index(
    style: StyleRegimeIndex,
    quote: IndexQuote,
    quote_date: date,
) -> StyleRegimeIndex:
    if not (math.isfinite(quote.price) and math.isfinite(quote.change_pct) and quote.price > 0):
        return style
    if style.as_of is not None and quote_date < style.as_of:
        return style

    live_close = round(quote.price, 2)
    live_1d = round(quote.change_pct, 2)
    live_factor = 1.0 + quote.change_pct / 100.0
    if live_factor <= 0:
        return style

    if style.as_of is not None and quote_date == style.as_of:
        if style.close is not None and style.close > 0:
            ratio = quote.price / style.close
        elif style.change_1d_pct is not None and (1.0 + style.change_1d_pct / 100.0) > 0:
            ratio = live_factor / (1.0 + style.change_1d_pct / 100.0)
        else:
            ratio = 1.0
    else:
        ratio = live_factor

    new_5d = (
        round(((1.0 + style.change_5d_pct / 100.0) * ratio - 1.0) * 100.0, 2)
        if style.change_5d_pct is not None and math.isfinite(style.change_5d_pct)
        else style.change_5d_pct
    )
    new_20d = (
        round(((1.0 + style.change_20d_pct / 100.0) * ratio - 1.0) * 100.0, 2)
        if style.change_20d_pct is not None and math.isfinite(style.change_20d_pct)
        else style.change_20d_pct
    )
    new_dd = style.drawdown_60d_pct
    if style.drawdown_60d_pct is not None and math.isfinite(style.drawdown_60d_pct):
        base_dd_factor = 1.0 + style.drawdown_60d_pct / 100.0
        if base_dd_factor > 0:
            new_dd = min(0.0, round((base_dd_factor * ratio - 1.0) * 100.0, 2))

    return style.model_copy(
        update={
            "as_of": quote_date,
            "close": live_close,
            "change_1d_pct": live_1d,
            "change_5d_pct": new_5d,
            "change_20d_pct": new_20d,
            "drawdown_60d_pct": new_dd,
        }
    )


def _overlay_cross_asset(
    cross_asset: CrossAssetMacroSnapshot | None,
    live_bundle: MarketLiveQuotesBundle,
    quote_date: date,
) -> CrossAssetMacroSnapshot | None:
    if cross_asset is None:
        return None
    updates: dict[str, object] = {}
    if live_bundle.style_quotes and cross_asset.style_indices:
        updates["style_indices"] = [
            _overlay_style_index(st, live_bundle.style_quotes[st.code], quote_date)
            if st.code in live_bundle.style_quotes
            else st
            for st in cross_asset.style_indices
        ]
    if (
        live_bundle.gold_price_cny is not None
        and math.isfinite(live_bundle.gold_price_cny)
        and live_bundle.gold_price_cny > 0
    ):
        updates["gold_price_cny"] = round(live_bundle.gold_price_cny, 2)
        if live_bundle.gold_symbol:
            updates["gold_symbol"] = live_bundle.gold_symbol
    if not updates:
        return cross_asset
    return cross_asset.model_copy(update=updates)


def apply_live_quotes_to_overview(
    overview: MarketOverview,
    live_bundle: MarketLiveQuotesBundle | None,
    *,
    market_quotes: Mapping[str, LiveQuote] | None = None,
    now: datetime | None = None,
) -> MarketOverview:
    """Overlay live indices, style benchmarks, gold price, and market temperature onto overview."""
    if live_bundle is None:
        return overview

    base_as_of = overview.base_as_of or overview.as_of
    freshness = classify_quote_freshness(base_as_of, live_bundle.quote_time, now)
    if freshness == "snapshot":
        return overview

    quote_date = to_shanghai(live_bundle.quote_time).date()
    new_indices = _overlay_index_list(overview.indices, live_bundle.indices)
    new_benchmarks = _overlay_index_list(overview.benchmark_indices, live_bundle.indices)
    new_cross_asset = _overlay_cross_asset(overview.cross_asset, live_bundle, quote_date)

    new_temp = overview.temperature
    if market_quotes:
        pe_samples = [
            q.pe_ttm
            for q in market_quotes.values()
            if q.pe_ttm is not None and math.isfinite(q.pe_ttm) and q.pe_ttm > 0
        ]
        if len(pe_samples) >= _MIN_MARKET_PE_SAMPLES:
            median_pe = round(statistics.median(pe_samples), 2)
            ep = 100.0 / median_pe
            spread = round(ep - overview.temperature.bond_yield, 2)
            if overview.temperature.pe_quantiles_10y:
                pe_pct = interpolate_percentile_from_quantiles(
                    overview.temperature.pe_quantiles_10y,
                    median_pe,
                )
                if pe_pct is None:
                    pe_pct = overview.temperature.pe_percentile
            elif overview.temperature.pe_median > 0:
                base_pe_med = overview.temperature.pe_median
                delta_ratio = (median_pe - base_pe_med) / base_pe_med
                pe_pct = round(
                    max(0.0, min(100.0, overview.temperature.pe_percentile + delta_ratio * 100.0)),
                    1,
                )
            else:
                pe_pct = overview.temperature.pe_percentile

            score, level, comment = score_market_temperature(pe_pct, spread)
            new_temp = overview.temperature.model_copy(
                update={
                    "score": score,
                    "level": level,
                    "pe_median": median_pe,
                    "pe_percentile": pe_pct,
                    "equity_bond_spread": spread,
                    "comment": comment,
                }
            )

    return overview.model_copy(
        update={
            "base_as_of": base_as_of,
            "as_of": quote_date,
            "quote_status": freshness,
            "quote_updated_at": live_bundle.quote_time,
            "quote_source": live_bundle.source,
            "indices": new_indices,
            "benchmark_indices": new_benchmarks,
            "temperature": new_temp,
            "cross_asset": new_cross_asset,
        }
    )
