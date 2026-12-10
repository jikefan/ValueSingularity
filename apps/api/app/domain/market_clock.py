"""Beijing time (Asia/Shanghai) trading session and quote freshness classifier."""

from __future__ import annotations

from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

from app.domain.models import QuoteFreshnessMode

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")


def to_shanghai(dt: datetime) -> datetime:
    """Convert an aware datetime (or naive datetime assumed UTC) to Asia/Shanghai."""
    aware = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt
    return aware.astimezone(SHANGHAI_TZ)


def today_shanghai(now: datetime | None = None) -> date:
    """Return the current calendar date in Asia/Shanghai."""
    ref = to_shanghai(now) if now is not None else datetime.now(SHANGHAI_TZ)
    return ref.date()


def is_a_share_trading_session(now: datetime | None = None) -> bool:
    """Return True during Mon-Fri A-share continuous/call auction trading windows."""
    ref = to_shanghai(now) if now is not None else datetime.now(SHANGHAI_TZ)
    if ref.weekday() >= 5:
        return False
    t = ref.time()
    return (time(9, 15) <= t <= time(11, 35)) or (time(12, 55) <= t <= time(15, 5))


def is_gold_trading_session(now: datetime | None = None) -> bool:
    """Return True during Shanghai Gold Exchange (AU0) day or night trading sessions."""
    ref = to_shanghai(now) if now is not None else datetime.now(SHANGHAI_TZ)
    wd = ref.weekday()
    t = ref.time()
    if wd <= 4 and time(9, 0) <= t <= time(15, 30):
        return True
    if wd <= 4 and t >= time(21, 0):
        return True
    return 1 <= wd <= 5 and t <= time(2, 30)


def classify_quote_freshness(
    base_as_of: date,
    quote_time: datetime | None,
    now: datetime | None = None,
) -> QuoteFreshnessMode:
    """Classify quote freshness as live, post_close, or snapshot relative to base_as_of."""
    if quote_time is None:
        return "snapshot"
    qt = to_shanghai(quote_time).date()
    today = today_shanghai(now)
    if is_a_share_trading_session(now) and qt == today and qt >= base_as_of:
        return "live"
    if qt > base_as_of:
        return "post_close"
    return "snapshot"
