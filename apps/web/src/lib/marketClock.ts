const SHANGHAI_TIMEZONE = 'Asia/Shanghai'

const SHANGHAI_CLOCK_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: SHANGHAI_TIMEZONE,
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

const SHANGHAI_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: SHANGHAI_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

const WEEKDAY_SET = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])

export type ShanghaiClockParts = {
  weekday: string
  isWeekday: boolean
  hour: number
  minute: number
  minutesSinceMidnight: number
}

function readPart(
  parts: readonly Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): string {
  return parts.find((part) => part.type === type)?.value ?? ''
}

function parseClockNumber(raw: string): number {
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) ? parsed : 0
}

export function getShanghaiClockParts(now: Date = new Date()): ShanghaiClockParts {
  const parts = SHANGHAI_CLOCK_FORMATTER.formatToParts(now)
  const weekday = readPart(parts, 'weekday')
  const rawHour = parseClockNumber(readPart(parts, 'hour'))
  const hour = rawHour === 24 ? 0 : rawHour
  const minute = parseClockNumber(readPart(parts, 'minute'))

  return {
    weekday,
    isWeekday: WEEKDAY_SET.has(weekday),
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
  }
}

export function isAShareTradingNow(now: Date = new Date()): boolean {
  const { isWeekday, minutesSinceMidnight } = getShanghaiClockParts(now)
  if (!isWeekday) {
    return false
  }
  const inMorningSession =
    minutesSinceMidnight >= 9 * 60 + 15 && minutesSinceMidnight <= 11 * 60 + 35
  const inAfternoonSession =
    minutesSinceMidnight >= 12 * 60 + 55 && minutesSinceMidnight <= 15 * 60 + 5
  return inMorningSession || inAfternoonSession
}

export function getRealtimeRefetchInterval(
  intervalMs: number,
  now: Date = new Date(),
): number | false {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return false
  }
  if (!isAShareTradingNow(now)) {
    return false
  }
  return intervalMs
}

export function formatShanghaiTime(isoDatetime: string): string {
  if (!isoDatetime) {
    return ''
  }
  const date = new Date(isoDatetime)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const parts = SHANGHAI_TIME_FORMATTER.formatToParts(date)
  const rawHour = readPart(parts, 'hour')
  const hour = rawHour === '24' ? '00' : rawHour.padStart(2, '0')
  const minute = readPart(parts, 'minute').padStart(2, '0')
  const second = readPart(parts, 'second').padStart(2, '0')
  return `${hour}:${minute}:${second}`
}
