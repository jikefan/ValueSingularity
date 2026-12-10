"""Unit tests for Beijing time trading sessions and quote freshness classification."""

from __future__ import annotations

from datetime import UTC, date, datetime

from app.domain.market_clock import (
    SHANGHAI_TZ,
    classify_quote_freshness,
    is_a_share_trading_session,
    is_gold_trading_session,
    to_shanghai,
    today_shanghai,
)


def test_to_shanghai_handles_naive_and_aware_datetimes() -> None:
    naive_utc = datetime(2026, 11, 20, 1, 30)
    sh = to_shanghai(naive_utc)
    assert sh.tzinfo == SHANGHAI_TZ
    assert sh.hour == 9
    assert sh.minute == 30

    aware_utc = datetime(2026, 11, 20, 7, 0, tzinfo=UTC)
    assert today_shanghai(aware_utc) == date(2026, 11, 20)
    assert today_shanghai(datetime(2026, 11, 20, 16, 30, tzinfo=UTC)) == date(2026, 11, 21)


def test_a_share_trading_session_windows() -> None:
    assert is_a_share_trading_session(datetime(2026, 11, 20, 9, 15, tzinfo=SHANGHAI_TZ))
    assert is_a_share_trading_session(datetime(2026, 11, 20, 11, 35, tzinfo=SHANGHAI_TZ))
    assert not is_a_share_trading_session(datetime(2026, 11, 20, 11, 36, tzinfo=SHANGHAI_TZ))
    assert not is_a_share_trading_session(datetime(2026, 11, 20, 12, 54, tzinfo=SHANGHAI_TZ))
    assert is_a_share_trading_session(datetime(2026, 11, 20, 12, 55, tzinfo=SHANGHAI_TZ))
    assert is_a_share_trading_session(datetime(2026, 11, 20, 15, 5, tzinfo=SHANGHAI_TZ))
    assert not is_a_share_trading_session(datetime(2026, 11, 20, 15, 6, tzinfo=SHANGHAI_TZ))
    # Saturday & Sunday
    assert not is_a_share_trading_session(datetime(2026, 11, 21, 10, 0, tzinfo=SHANGHAI_TZ))
    assert not is_a_share_trading_session(datetime(2026, 11, 22, 10, 0, tzinfo=SHANGHAI_TZ))


def test_gold_trading_session_day_and_night_windows() -> None:
    # Friday day + night
    assert is_gold_trading_session(datetime(2026, 11, 20, 9, 0, tzinfo=SHANGHAI_TZ))
    assert is_gold_trading_session(datetime(2026, 11, 20, 15, 30, tzinfo=SHANGHAI_TZ))
    assert not is_gold_trading_session(datetime(2026, 11, 20, 15, 31, tzinfo=SHANGHAI_TZ))
    assert is_gold_trading_session(datetime(2026, 11, 20, 21, 0, tzinfo=SHANGHAI_TZ))
    assert is_gold_trading_session(datetime(2026, 11, 20, 23, 59, tzinfo=SHANGHAI_TZ))
    # Saturday early morning (continuation of Friday night session)
    assert is_gold_trading_session(datetime(2026, 11, 21, 2, 30, tzinfo=SHANGHAI_TZ))
    assert not is_gold_trading_session(datetime(2026, 11, 21, 2, 31, tzinfo=SHANGHAI_TZ))
    assert not is_gold_trading_session(datetime(2026, 11, 21, 21, 0, tzinfo=SHANGHAI_TZ))
    # Monday early morning should not be open (Sunday night has no session)
    assert not is_gold_trading_session(datetime(2026, 11, 23, 1, 0, tzinfo=SHANGHAI_TZ))


def test_classify_quote_freshness_modes() -> None:
    base = date(2026, 11, 19)
    assert classify_quote_freshness(base, None) == "snapshot"

    # During Friday trading with today's quote -> live
    friday_10am = datetime(2026, 11, 20, 10, 0, tzinfo=SHANGHAI_TZ)
    assert classify_quote_freshness(base, friday_10am, friday_10am) == "live"
    assert classify_quote_freshness(date(2026, 11, 20), friday_10am, friday_10am) == "live"

    # Holiday / non-trading day where upstream still returns D-1 quote -> not live
    holiday_10am = datetime(2026, 11, 20, 10, 0, tzinfo=SHANGHAI_TZ)
    d_minus_1_quote = datetime(2026, 11, 19, 15, 0, tzinfo=SHANGHAI_TZ)
    assert classify_quote_freshness(base, d_minus_1_quote, holiday_10am) == "snapshot"

    # Post-close before nightly sync updates base_as_of -> post_close
    friday_16pm = datetime(2026, 11, 20, 16, 0, tzinfo=SHANGHAI_TZ)
    friday_close_quote = datetime(2026, 11, 20, 15, 0, tzinfo=SHANGHAI_TZ)
    assert classify_quote_freshness(base, friday_close_quote, friday_16pm) == "post_close"

    # Already synced to today's close outside trading hours -> snapshot
    assert (
        classify_quote_freshness(date(2026, 11, 20), friday_close_quote, friday_16pm) == "snapshot"
    )
