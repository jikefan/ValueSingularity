"""Pure parsers and symbol helpers for Tencent and Sina real-time quote feeds."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime

from app.domain.market_clock import SHANGHAI_TZ, to_shanghai
from app.domain.models import IndexQuote, LiveQuote, MarketLiveQuotesBundle, StockExchange

_CODE_RE = re.compile(r"^[0-9]{6}$", re.ASCII)
_PREFIXED_SYMBOL_RE = re.compile(r"^(sh|sz|bj)([0-9]{6})$", re.IGNORECASE | re.ASCII)
_TENCENT_LINE_RE = re.compile(r'v_([a-zA-Z0-9_]+)\s*=\s*"([^"]*)"')
_SINA_LINE_RE = re.compile(r'var\s+hq_str_([a-zA-Z0-9_]+)\s*=\s*"([^"]*)"')

# (prefixed_symbol) -> (canonical_code, fallback_name, in_overview_indices, style_key)
_INDEX_SPECS: dict[str, tuple[str, str, bool, str | None]] = {
    "sh000001": ("000001", "上证指数", True, None),
    "sz399001": ("399001", "深证成指", True, None),
    "sz399006": ("399006", "创业板指", True, "sz399006"),
    "sh000688": ("000688", "科创50", True, "sh000688"),
    "sh000300": ("000300", "沪深300", True, "sh000300"),
    "sh000015": ("000015", "上证红利", False, "sh000015"),
}

TENCENT_MARKET_INDEX_SYMBOLS: tuple[str, ...] = tuple(_INDEX_SPECS.keys())
SINA_GOLD_SYMBOL = "nf_AU0"


@dataclass(frozen=True, slots=True)
class GoldLiveQuote:
    price_cny: float
    prev_close: float | None
    quote_time: datetime
    symbol: str = "AU0"


def infer_exchange_from_code(code: str) -> StockExchange | None:
    """Infer A-share exchange from 6-digit code without misclassifying 920xxx BJ codes."""
    cleaned = code.strip()
    if not _CODE_RE.fullmatch(cleaned):
        return None
    if cleaned.startswith(("60", "68")):
        return "SH"
    if cleaned.startswith(("00", "30")):
        return "SZ"
    if cleaned.startswith(("4", "8", "92")):
        return "BJ"
    return None


def to_prefixed_a_share_symbol(code: str, exchange: StockExchange | None = None) -> str:
    """Convert a 6-digit A-share code to Tencent/Sina prefixed form (e.g. sh600519)."""
    cleaned = code.strip()
    if not _CODE_RE.fullmatch(cleaned):
        raise ValueError(f"Invalid 6-digit A-share code: {code!r}")
    resolved = exchange if exchange is not None else infer_exchange_from_code(cleaned)
    if resolved is None:
        raise ValueError(f"Unsupported A-share code prefix: {code!r}")
    return f"{resolved.lower()}{cleaned}"


def parse_prefixed_symbol(symbol: str) -> tuple[StockExchange, str] | None:
    """Parse sh/sz/bj prefixed 6-digit symbol into (exchange, code)."""
    match = _PREFIXED_SYMBOL_RE.fullmatch(symbol.strip())
    if match is None:
        return None
    prefix = match.group(1).upper()
    code = match.group(2)
    if prefix == "SH":
        return "SH", code
    if prefix == "SZ":
        return "SZ", code
    if prefix == "BJ":
        return "BJ", code
    return None


def _part(parts: list[str], idx: int) -> str:
    return parts[idx].strip() if 0 <= idx < len(parts) else ""


def _opt_float(raw: str) -> float | None:
    cleaned = raw.strip()
    if not cleaned or cleaned in {"-", "--", "nan", "NaN", "None"}:
        return None
    try:
        num = float(cleaned)
    except ValueError:
        return None
    return num if math.isfinite(num) else None


def _opt_positive_float(raw: str) -> float | None:
    num = _opt_float(raw)
    if num is None or num <= 0:
        return None
    return num


def _fallback_now(now: datetime | None) -> datetime:
    if now is not None:
        return to_shanghai(now)
    return datetime.now(SHANGHAI_TZ)


def _parse_tencent_datetime(raw: str, *, now: datetime | None) -> datetime:
    cleaned = raw.strip()
    for fmt in ("%Y%m%d%H%M%S", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(cleaned, fmt).replace(tzinfo=SHANGHAI_TZ)
        except ValueError:
            continue
    return _fallback_now(now)


def _parse_sina_datetime(raw_date: str, raw_time: str, *, now: datetime | None) -> datetime:
    d_str = raw_date.strip()
    t_str = raw_time.strip()
    if d_str and t_str:
        if ":" not in t_str and t_str.isdigit() and len(t_str) in {5, 6}:
            padded = t_str.zfill(6)
            t_str = f"{padded[0:2]}:{padded[2:4]}:{padded[4:6]}"
        try:
            return datetime.strptime(f"{d_str} {t_str}", "%Y-%m-%d %H:%M:%S").replace(
                tzinfo=SHANGHAI_TZ
            )
        except ValueError:
            pass
    return _fallback_now(now)


def _resolve_change_pct(
    explicit_pct: float | None,
    price: float,
    prev_close: float | None,
) -> float | None:
    if explicit_pct is not None:
        return round(explicit_pct, 2)
    if prev_close is not None and prev_close > 0:
        return round(((price / prev_close) - 1.0) * 100.0, 2)
    return None


def parse_tencent_quote_response(
    text: str,
    *,
    now: datetime | None = None,
) -> dict[str, LiveQuote]:
    """Parse Tencent qt/sqt response text into LiveQuote records keyed by 6-digit code."""
    quotes: dict[str, LiveQuote] = {}
    if not text:
        return quotes

    for match in _TENCENT_LINE_RE.finditer(text):
        key = match.group(1)
        payload = match.group(2)
        if key == "pv_none_match" or not payload:
            continue

        parsed_symbol = parse_prefixed_symbol(key)
        parts = payload.split("~")
        if len(parts) < 33:
            continue

        if parsed_symbol is not None:
            exchange, code = parsed_symbol
        else:
            raw_code = _part(parts, 2)
            inferred = infer_exchange_from_code(raw_code)
            if inferred is None:
                continue
            exchange, code = inferred, raw_code

        price = _opt_positive_float(_part(parts, 3))
        if price is None:
            continue

        prev_close = _opt_positive_float(_part(parts, 4))
        change_pct = _resolve_change_pct(_opt_float(_part(parts, 32)), price, prev_close)
        turnover_pct = _opt_float(_part(parts, 38))
        if turnover_pct is not None and turnover_pct < 0:
            turnover_pct = None
        pe_ttm = _opt_float(_part(parts, 39))
        mv_yi = _opt_positive_float(_part(parts, 45))
        total_mv_yuan = round(mv_yi * 1e8, 2) if mv_yi is not None else None
        pb = _opt_positive_float(_part(parts, 46))
        quote_time = _parse_tencent_datetime(_part(parts, 30), now=now)

        quotes[code] = LiveQuote(
            code=code,
            exchange=exchange,
            price=price,
            prev_close=prev_close,
            change_pct=change_pct,
            pe_ttm=pe_ttm,
            pb=pb,
            total_mv_yuan=total_mv_yuan,
            turnover_pct=turnover_pct,
            quote_time=quote_time,
            source="tencent",
        )
    return quotes


def parse_tencent_index_quotes(
    text: str,
    *,
    now: datetime | None = None,
) -> MarketLiveQuotesBundle | None:
    """Parse Tencent index response into MarketLiveQuotesBundle (indices + style_quotes)."""
    if not text:
        return None

    indices: dict[str, IndexQuote] = {}
    style_quotes: dict[str, IndexQuote] = {}
    quote_times: list[datetime] = []

    for match in _TENCENT_LINE_RE.finditer(text):
        key = match.group(1).lower()
        payload = match.group(2)
        if key == "pv_none_match" or not payload or key not in _INDEX_SPECS:
            continue

        parts = payload.split("~")
        if len(parts) < 33:
            continue

        price = _opt_positive_float(_part(parts, 3))
        if price is None:
            continue

        canonical_code, fallback_name, include_in_indices, style_key = _INDEX_SPECS[key]
        name = _part(parts, 1) or fallback_name
        prev_close = _opt_positive_float(_part(parts, 4))
        change_pct = _resolve_change_pct(_opt_float(_part(parts, 32)), price, prev_close)
        if change_pct is None:
            change_pct = 0.0

        quote_time = _parse_tencent_datetime(_part(parts, 30), now=now)
        quote_times.append(quote_time)

        if include_in_indices:
            indices[canonical_code] = IndexQuote(
                code=canonical_code,
                name=name,
                price=round(price, 2),
                change_pct=change_pct,
            )
        if style_key is not None:
            style_quotes[style_key] = IndexQuote(
                code=style_key,
                name=name,
                price=round(price, 2),
                change_pct=change_pct,
            )

    if not indices and not style_quotes:
        return None

    return MarketLiveQuotesBundle(
        indices=indices,
        style_quotes=style_quotes,
        quote_time=max(quote_times),
        source="tencent",
    )


def parse_sina_quote_response(
    text: str,
    *,
    now: datetime | None = None,
) -> dict[str, LiveQuote]:
    """Parse Sina hq.sinajs.cn A-share stock/index lines into LiveQuote records."""
    quotes: dict[str, LiveQuote] = {}
    if not text:
        return quotes

    for match in _SINA_LINE_RE.finditer(text):
        key = match.group(1)
        payload = match.group(2)
        if not payload:
            continue

        parsed_symbol = parse_prefixed_symbol(key)
        if parsed_symbol is None:
            continue
        exchange, code = parsed_symbol

        parts = payload.split(",")
        if len(parts) < 32:
            continue

        price = _opt_positive_float(_part(parts, 3))
        if price is None:
            continue

        prev_close = _opt_positive_float(_part(parts, 2))
        change_pct = _resolve_change_pct(None, price, prev_close)
        quote_time = _parse_sina_datetime(_part(parts, 30), _part(parts, 31), now=now)

        quotes[code] = LiveQuote(
            code=code,
            exchange=exchange,
            price=price,
            prev_close=prev_close,
            change_pct=change_pct,
            pe_ttm=None,
            pb=None,
            total_mv_yuan=None,
            turnover_pct=None,
            quote_time=quote_time,
            source="sina",
        )
    return quotes


def parse_sina_index_quotes(
    text: str,
    *,
    now: datetime | None = None,
) -> MarketLiveQuotesBundle | None:
    """Parse Sina index response lines into MarketLiveQuotesBundle."""
    if not text:
        return None

    indices: dict[str, IndexQuote] = {}
    style_quotes: dict[str, IndexQuote] = {}
    quote_times: list[datetime] = []

    for match in _SINA_LINE_RE.finditer(text):
        key = match.group(1).lower()
        payload = match.group(2)
        if not payload or key not in _INDEX_SPECS:
            continue

        parts = payload.split(",")
        if len(parts) < 32:
            continue

        price = _opt_positive_float(_part(parts, 3))
        if price is None:
            continue

        canonical_code, fallback_name, include_in_indices, style_key = _INDEX_SPECS[key]
        name = _part(parts, 0) or fallback_name
        prev_close = _opt_positive_float(_part(parts, 2))
        change_pct = _resolve_change_pct(None, price, prev_close)
        if change_pct is None:
            change_pct = 0.0

        quote_time = _parse_sina_datetime(_part(parts, 30), _part(parts, 31), now=now)
        quote_times.append(quote_time)

        if include_in_indices:
            indices[canonical_code] = IndexQuote(
                code=canonical_code,
                name=name,
                price=round(price, 2),
                change_pct=change_pct,
            )
        if style_key is not None:
            style_quotes[style_key] = IndexQuote(
                code=style_key,
                name=name,
                price=round(price, 2),
                change_pct=change_pct,
            )

    if not indices and not style_quotes:
        return None

    return MarketLiveQuotesBundle(
        indices=indices,
        style_quotes=style_quotes,
        quote_time=max(quote_times),
        source="sina",
    )


def parse_sina_gold_quote(
    text: str,
    *,
    now: datetime | None = None,
) -> GoldLiveQuote | None:
    """Parse Sina nf_AU0 SHFE continuous gold quote line."""
    if not text:
        return None

    for match in _SINA_LINE_RE.finditer(text):
        key = match.group(1).lower()
        payload = match.group(2)
        if key != "nf_au0" or not payload:
            continue

        parts = payload.split(",")
        if len(parts) < 18:
            continue

        price = _opt_positive_float(_part(parts, 8))
        if price is None:
            continue

        prev_close = _opt_positive_float(_part(parts, 10))
        quote_time = _parse_sina_datetime(_part(parts, 17), _part(parts, 1), now=now)
        return GoldLiveQuote(
            price_cny=round(price, 2),
            prev_close=round(prev_close, 2) if prev_close is not None else None,
            quote_time=quote_time,
            symbol="AU0",
        )
    return None
