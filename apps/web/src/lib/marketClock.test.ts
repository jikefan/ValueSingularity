import { afterEach, describe, expect, it } from 'vitest'
import {
  formatShanghaiTime,
  getRealtimeRefetchInterval,
  getShanghaiClockParts,
  isAShareTradingNow,
} from './marketClock'

const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState')

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
}

describe('marketClock', () => {
  afterEach(() => {
    if (originalVisibilityDescriptor) {
      Object.defineProperty(document, 'visibilityState', originalVisibilityDescriptor)
    } else {
      setDocumentVisibility('visible')
    }
  })

  it('extracts Asia/Shanghai weekday and minutes independent of host timezone', () => {
    // 2026-11-18 is Wednesday. 01:30 UTC === 09:30 CST.
    const morning = getShanghaiClockParts(new Date('2026-11-18T01:30:00Z'))
    expect(morning.weekday).toBe('Wed')
    expect(morning.isWeekday).toBe(true)
    expect(morning.hour).toBe(9)
    expect(morning.minute).toBe(30)
    expect(morning.minutesSinceMidnight).toBe(9 * 60 + 30)

    // 16:05 UTC on Wednesday === 00:05 CST on Thursday.
    const midnight = getShanghaiClockParts(new Date('2026-11-18T16:05:00Z'))
    expect(midnight.weekday).toBe('Thu')
    expect(midnight.isWeekday).toBe(true)
    expect(midnight.hour).toBe(0)
    expect(midnight.minute).toBe(5)
    expect(midnight.minutesSinceMidnight).toBe(5)
  })

  it('evaluates A-share trading hours including morning, lunch break, afternoon, and weekends', () => {
    // 2026-11-18 (Wed) morning session boundaries
    expect(isAShareTradingNow(new Date('2026-11-18T01:14:00Z'))).toBe(false) // 09:14 CST
    expect(isAShareTradingNow(new Date('2026-11-18T01:15:00Z'))).toBe(true) // 09:15 CST
    expect(isAShareTradingNow(new Date('2026-11-18T02:30:00Z'))).toBe(true) // 10:30 CST
    expect(isAShareTradingNow(new Date('2026-11-18T03:35:00Z'))).toBe(true) // 11:35 CST
    expect(isAShareTradingNow(new Date('2026-11-18T03:36:00Z'))).toBe(false) // 11:36 CST

    // Lunch break
    expect(isAShareTradingNow(new Date('2026-11-18T04:00:00Z'))).toBe(false) // 12:00 CST
    expect(isAShareTradingNow(new Date('2026-11-18T04:54:00Z'))).toBe(false) // 12:54 CST

    // Afternoon session boundaries
    expect(isAShareTradingNow(new Date('2026-11-18T04:55:00Z'))).toBe(true) // 12:55 CST
    expect(isAShareTradingNow(new Date('2026-11-18T06:00:00Z'))).toBe(true) // 14:00 CST
    expect(isAShareTradingNow(new Date('2026-11-18T07:05:00Z'))).toBe(true) // 15:05 CST
    expect(isAShareTradingNow(new Date('2026-11-18T07:06:00Z'))).toBe(false) // 15:06 CST

    // Weekends (2026-11-21 Sat, 2026-11-22 Sun)
    expect(isAShareTradingNow(new Date('2026-11-21T02:00:00Z'))).toBe(false) // Sat 10:00 CST
    expect(isAShareTradingNow(new Date('2026-11-22T06:00:00Z'))).toBe(false) // Sun 14:00 CST
  })

  it('gates realtime refetch interval on trading hours and document visibility', () => {
    const tradingMoment = new Date('2026-11-18T02:00:00Z') // Wed 10:00 CST
    const lunchMoment = new Date('2026-11-18T04:15:00Z') // Wed 12:15 CST
    const weekendMoment = new Date('2026-11-21T02:00:00Z') // Sat 10:00 CST

    setDocumentVisibility('visible')
    expect(getRealtimeRefetchInterval(30_000, tradingMoment)).toBe(30_000)
    expect(getRealtimeRefetchInterval(30_000, lunchMoment)).toBe(false)
    expect(getRealtimeRefetchInterval(30_000, weekendMoment)).toBe(false)

    setDocumentVisibility('hidden')
    expect(getRealtimeRefetchInterval(30_000, tradingMoment)).toBe(false)
  })

  it('formats ISO timestamps in Asia/Shanghai as HH:MM:SS', () => {
    expect(formatShanghaiTime('2026-11-18T02:05:09Z')).toBe('10:05:09')
    expect(formatShanghaiTime('2026-11-18T16:00:04Z')).toBe('00:00:04')
    expect(formatShanghaiTime('not-a-date')).toBe('')
    expect(formatShanghaiTime('')).toBe('')
  })
})
