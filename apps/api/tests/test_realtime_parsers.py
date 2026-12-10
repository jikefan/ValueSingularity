"""Unit tests for Tencent and Sina real-time quote parsers and symbol helpers."""

from __future__ import annotations

from datetime import datetime

import pytest

from app.adapters.realtime import (
    infer_exchange_from_code,
    parse_prefixed_symbol,
    parse_sina_gold_quote,
    parse_sina_index_quotes,
    parse_sina_quote_response,
    parse_tencent_index_quotes,
    parse_tencent_quote_response,
    to_prefixed_a_share_symbol,
)
from app.domain.market_clock import SHANGHAI_TZ


def _make_tencent_line(
    symbol: str,
    *,
    name: str,
    code: str,
    price: str,
    prev_close: str,
    quote_time: str = "20261210143015",
    change_pct: str = "1.25",
    turnover_pct: str = "0.85",
    pe_ttm: str = "22.50",
    total_mv_yi: str = "18840.00",
    pb: str = "6.80",
) -> str:
    fields = [""] * 50
    fields[0] = "1"
    fields[1] = name
    fields[2] = code
    fields[3] = price
    fields[4] = prev_close
    fields[30] = quote_time
    fields[32] = change_pct
    fields[38] = turnover_pct
    fields[39] = pe_ttm
    fields[45] = total_mv_yi
    fields[46] = pb
    return f'v_{symbol}="{"~".join(fields)}";'


def _make_sina_stock_line(
    symbol: str,
    *,
    name: str,
    open_px: str,
    prev_close: str,
    price: str,
    trade_date: str = "2026-12-10",
    trade_time: str = "14:30:00",
) -> str:
    fields = ["0"] * 33
    fields[0] = name
    fields[1] = open_px
    fields[2] = prev_close
    fields[3] = price
    fields[30] = trade_date
    fields[31] = trade_time
    return f'var hq_str_{symbol}="{",".join(fields)}";'


def test_symbol_helpers_respect_bj_920_and_exchanges() -> None:
    assert infer_exchange_from_code("600519") == "SH"
    assert infer_exchange_from_code("688981") == "SH"
    assert infer_exchange_from_code("000001") == "SZ"
    assert infer_exchange_from_code("300750") == "SZ"
    assert infer_exchange_from_code("430047") == "BJ"
    assert infer_exchange_from_code("830799") == "BJ"
    assert infer_exchange_from_code("920001") == "BJ"

    assert to_prefixed_a_share_symbol("600519") == "sh600519"
    assert to_prefixed_a_share_symbol("000858") == "sz000858"
    assert to_prefixed_a_share_symbol("920001") == "bj920001"
    assert to_prefixed_a_share_symbol("600519", "SZ") == "sz600519"

    assert parse_prefixed_symbol("bj920001") == ("BJ", "920001")
    assert parse_prefixed_symbol("SH600519") == ("SH", "600519")
    assert parse_prefixed_symbol("nf_AU0") is None

    with pytest.raises(ValueError):
        to_prefixed_a_share_symbol("invalid")


def test_parse_tencent_quote_response_handles_markets_negative_pe_and_bad_rows() -> None:
    payload = "\n".join(
        [
            'v_pv_none_match="1";',
            'v_sh600000="";',
            'v_sz000002="1~万科A~000002~short";',
            _make_tencent_line(
                "sh600519",
                name="贵州茅台",
                code="600519",
                price="1500.00",
                prev_close="1480.00",
                change_pct="1.35",
                turnover_pct="0.42",
                pe_ttm="24.60",
                total_mv_yi="18840.00",
                pb="7.10",
            ),
            _make_tencent_line(
                "sz000858",
                name="五粮液",
                code="000858",
                price="140.00",
                prev_close="140.00",
                change_pct="",
                turnover_pct="-",
                pe_ttm="-12.50",
                total_mv_yi="",
                pb="",
            ),
            _make_tencent_line(
                "bj920001",
                name="北交示例",
                code="920001",
                price="18.50",
                prev_close="18.00",
                change_pct="2.78",
                pe_ttm="19.20",
                total_mv_yi="55.00",
                pb="2.30",
            ),
            _make_tencent_line(
                "sh600036",
                name="停牌股",
                code="600036",
                price="0.00",
                prev_close="35.00",
            ),
        ]
    )

    quotes = parse_tencent_quote_response(payload)
    assert set(quotes.keys()) == {"600519", "000858", "920001"}

    moutai = quotes["600519"]
    assert moutai.exchange == "SH"
    assert moutai.price == 1500.0
    assert moutai.prev_close == 1480.0
    assert moutai.change_pct == 1.35
    assert moutai.turnover_pct == 0.42
    assert moutai.pe_ttm == 24.6
    assert moutai.total_mv_yuan == pytest.approx(18840.00 * 1e8)
    assert moutai.pb == 7.1
    assert moutai.quote_time == datetime(2026, 12, 10, 14, 30, 15, tzinfo=SHANGHAI_TZ)
    assert moutai.source == "tencent"

    wuliangye = quotes["000858"]
    assert wuliangye.exchange == "SZ"
    assert wuliangye.pe_ttm == -12.5
    assert wuliangye.pb is None
    assert wuliangye.total_mv_yuan is None
    assert wuliangye.change_pct == 0.0

    bj = quotes["920001"]
    assert bj.exchange == "BJ"
    assert bj.total_mv_yuan == pytest.approx(55.0 * 1e8)


def test_parse_tencent_index_quotes_populates_indices_and_styles() -> None:
    payload = "\n".join(
        [
            _make_tencent_line(
                "sh000001",
                name="上证指数",
                code="000001",
                price="3350.25",
                prev_close="3320.00",
                change_pct="0.91",
                pe_ttm="",
                total_mv_yi="",
                pb="",
            ),
            _make_tencent_line(
                "sz399001",
                name="深证成指",
                code="399001",
                price="10800.10",
                prev_close="10700.00",
                change_pct="0.94",
                pe_ttm="",
                total_mv_yi="",
                pb="",
            ),
            _make_tencent_line(
                "sz399006",
                name="创业板指",
                code="399006",
                price="2250.50",
                prev_close="2200.00",
                change_pct="2.30",
                pe_ttm="",
                total_mv_yi="",
                pb="",
            ),
            _make_tencent_line(
                "sh000688",
                name="科创50",
                code="000688",
                price="980.40",
                prev_close="990.00",
                change_pct="-0.97",
                pe_ttm="",
                total_mv_yi="",
                pb="",
            ),
            _make_tencent_line(
                "sh000300",
                name="沪深300",
                code="000300",
                price="3980.00",
                prev_close="3950.00",
                change_pct="0.76",
                pe_ttm="",
                total_mv_yi="",
                pb="",
            ),
            _make_tencent_line(
                "sh000015",
                name="上证红利",
                code="000015",
                price="3150.00",
                prev_close="3120.00",
                change_pct="0.96",
                pe_ttm="",
                total_mv_yi="",
                pb="",
            ),
        ]
    )

    bundle = parse_tencent_index_quotes(payload)
    assert bundle is not None
    assert set(bundle.indices.keys()) == {"000001", "399001", "399006", "000688", "000300"}
    assert set(bundle.style_quotes.keys()) == {"sz399006", "sh000688", "sh000300", "sh000015"}
    assert bundle.indices["000300"].price == 3980.0
    assert bundle.style_quotes["sh000015"].change_pct == 0.96
    assert bundle.source == "tencent"


def test_parse_sina_stocks_indices_and_gold_au0() -> None:
    stock_text = "\n".join(
        [
            _make_sina_stock_line(
                "sh600519",
                name="贵州茅台",
                open_px="1490.00",
                prev_close="1480.00",
                price="1510.00",
            ),
            _make_sina_stock_line(
                "bj920001",
                name="北交测试",
                open_px="10.00",
                prev_close="10.00",
                price="10.50",
            ),
            _make_sina_stock_line(
                "sz000002",
                name="停牌",
                open_px="0.00",
                prev_close="8.00",
                price="0.00",
            ),
            'var hq_str_sh600000="";',
        ]
    )
    quotes = parse_sina_quote_response(stock_text)
    assert set(quotes.keys()) == {"600519", "920001"}
    assert quotes["600519"].price == 1510.0
    assert quotes["600519"].change_pct == pytest.approx(2.03)
    assert quotes["600519"].pe_ttm is None
    assert quotes["600519"].pb is None
    assert quotes["600519"].total_mv_yuan is None
    assert quotes["600519"].source == "sina"
    assert quotes["920001"].exchange == "BJ"

    idx_text = "\n".join(
        [
            _make_sina_stock_line(
                "sh000001", name="上证指数", open_px="3300", prev_close="3300", price="3333.00"
            ),
            _make_sina_stock_line(
                "sh000300", name="沪深300", open_px="3900", prev_close="3900", price="3939.00"
            ),
            _make_sina_stock_line(
                "sh000015", name="上证红利", open_px="3100", prev_close="3100", price="3131.00"
            ),
        ]
    )
    idx_bundle = parse_sina_index_quotes(idx_text)
    assert idx_bundle is not None
    assert idx_bundle.source == "sina"
    assert idx_bundle.indices["000300"].change_pct == 1.0
    assert idx_bundle.style_quotes["sh000015"].price == 3131.0

    gold_fields = ["0"] * 20
    gold_fields[0] = "黄金连续"
    gold_fields[1] = "231500"
    gold_fields[8] = "618.45"
    gold_fields[10] = "614.20"
    gold_fields[17] = "2026-12-10"
    gold_line = f'var hq_str_nf_AU0="{",".join(gold_fields)}";'
    gold = parse_sina_gold_quote(gold_line)
    assert gold is not None
    assert gold.symbol == "AU0"
    assert gold.price_cny == 618.45
    assert gold.prev_close == 614.20
    assert gold.quote_time == datetime(2026, 12, 10, 23, 15, 0, tzinfo=SHANGHAI_TZ)

    assert parse_sina_gold_quote('var hq_str_nf_AU0="short,line";') is None
    bad_gold = list(gold_fields)
    bad_gold[8] = "0"
    assert parse_sina_gold_quote(f'var hq_str_nf_AU0="{",".join(bad_gold)}";') is None
