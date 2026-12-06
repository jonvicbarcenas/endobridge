import type { DailyLogRecord } from '../types/monitoring'

/**
 * Groups daily logs into chart buckets for a chosen time range. Work is
 * O(n log b) for n logs and b buckets, so years of daily logs stay fast.
 * Observational only: it averages what the user logged and nothing more.
 */

export type RangeKey = '7d' | '30d' | '90d' | '12m' | 'all'
export type BucketUnit = 'day' | 'week' | 'month' | 'year'

export const rangeOptions: { value: RangeKey; label: string; title: string }[] = [
  { value: '7d', label: 'Week', title: 'Last 7 days, by day' },
  { value: '30d', label: 'Month', title: 'Last 30 days, by day' },
  { value: '90d', label: '3 months', title: 'Last 13 weeks, by week' },
  { value: '12m', label: 'Year', title: 'Last 12 months, by month' },
  { value: 'all', label: 'All time', title: 'Everything you have logged' },
]

export interface TrendBucket {
  start: Date
  /** Exclusive. */
  end: Date
  label: string
  /** Long label for tooltips and the values table. */
  fullLabel: string
  daysLogged: number
  daysInBucket: number
  avgSleep: number | null
  avgStress: number | null
  avgWeight: number | null
  topMood: string | null
}

export interface TrendPeriod {
  range: RangeKey
  unit: BucketUnit
  start: Date
  end: Date
  label: string
  buckets: TrendBucket[]
  daysLogged: number
  daysInPeriod: number
  avgSleep: number | null
  avgStress: number | null
  avgWeight: number | null
  topMood: string | null
  hasPrevious: boolean
  hasNext: boolean
  isEmpty: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000

function startOfDay(date: Date) {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy
}

function addDays(date: Date, days: number) {
  const copy = new Date(date)
  copy.setDate(copy.getDate() + days)
  return copy
}

function startOfWeek(date: Date) {
  const day = startOfDay(date)
  // Weeks start on Monday.
  return addDays(day, -((day.getDay() + 6) % 7))
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function addMonths(date: Date, months: number) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1)
}

function startOfYear(date: Date) {
  return new Date(date.getFullYear(), 0, 1)
}

export function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function daysBetween(start: Date, end: Date) {
  return Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / DAY_MS)
}

function round1(value: number) {
  return Math.round(value * 10) / 10
}

export interface DayLog {
  day: Date
  log: DailyLogRecord
}

/** One log per calendar day (the most recently saved wins), oldest first. Compute once, reuse per range. */
export function logsByDay(logs: DailyLogRecord[]): DayLog[] {
  const byDay = new Map<string, DayLog>()
  for (const log of logs) {
    const date = new Date(log.date)
    if (Number.isNaN(date.getTime())) continue
    const key = localDateKey(date)
    const existing = byDay.get(key)
    if (!existing || Date.parse(log.createdAt ?? log.date) >= Date.parse(existing.log.createdAt ?? existing.log.date)) {
      byDay.set(key, { day: startOfDay(date), log })
    }
  }
  return [...byDay.values()].sort((left, right) => left.day.getTime() - right.day.getTime())
}

interface Window {
  unit: BucketUnit
  starts: Date[]
  end: Date
}

function windowFor(range: RangeKey, offset: number, now: Date, earliest: Date | null): Window {
  const today = startOfDay(now)
  if (range === '7d' || range === '30d') {
    const length = range === '7d' ? 7 : 30
    const end = addDays(today, 1 + offset * length)
    const starts = Array.from({ length }, (_, index) => addDays(end, index - length))
    return { unit: 'day', starts, end }
  }
  if (range === '90d') {
    const end = addDays(startOfWeek(today), 7 + offset * 13 * 7)
    const starts = Array.from({ length: 13 }, (_, index) => addDays(end, (index - 13) * 7))
    return { unit: 'week', starts, end }
  }
  if (range === '12m') {
    const end = addMonths(startOfMonth(today), 1 + offset * 12)
    const starts = Array.from({ length: 12 }, (_, index) => addMonths(end, index - 12))
    return { unit: 'month', starts, end }
  }
  // All time: monthly buckets, or yearly when that would be more than three years of months.
  const first = earliest ?? today
  const months = (today.getFullYear() - first.getFullYear()) * 12 + today.getMonth() - first.getMonth() + 1
  if (months > 36) {
    const startYear = startOfYear(first).getFullYear()
    const count = today.getFullYear() - startYear + 1
    const starts = Array.from({ length: count }, (_, index) => new Date(startYear + index, 0, 1))
    return { unit: 'year', starts, end: new Date(today.getFullYear() + 1, 0, 1) }
  }
  const startMonth = startOfMonth(first)
  const count = Math.max(1, months)
  const starts = Array.from({ length: count }, (_, index) => addMonths(startMonth, index))
  return { unit: 'month', starts, end: addMonths(startOfMonth(today), 1) }
}

function bucketLabels(unit: BucketUnit, start: Date, end: Date, spansYears: boolean) {
  const lastDay = addDays(end, -1)
  if (unit === 'day') {
    return {
      label: start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      fullLabel: start.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    }
  }
  if (unit === 'week') {
    return {
      label: start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      fullLabel: `Week of ${start.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })} – ${lastDay.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}`,
    }
  }
  if (unit === 'month') {
    return {
      label: start.toLocaleDateString(undefined, spansYears ? { month: 'short', year: '2-digit' } : { month: 'short' }),
      fullLabel: start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
    }
  }
  return { label: String(start.getFullYear()), fullLabel: String(start.getFullYear()) }
}

function periodLabel(start: Date, end: Date) {
  const last = addDays(end, -1)
  const sameYear = start.getFullYear() === last.getFullYear()
  const from = start.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
  const to = last.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${from} – ${to}`
}

function topOf(counts: Map<string, number>) {
  let best: string | null = null
  let bestCount = 0
  counts.forEach((count, mood) => {
    if (count > bestCount) {
      best = mood
      bestCount = count
    }
  })
  return best
}

function moodsOf(log: DailyLogRecord) {
  return (log.mood ?? '')
    .split(',')
    .map((mood) => mood.trim())
    .filter(Boolean)
}

/** Index of the bucket containing `time`, or -1. `starts` must be ascending. */
function bucketIndex(starts: number[], end: number, time: number) {
  if (time < starts[0] || time >= end) return -1
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= time) low = middle
    else high = middle - 1
  }
  return low
}

interface Accumulator {
  days: number
  sleep: number[]
  stress: number[]
  weight: number[]
  moods: Map<string, number>
}

const emptyAccumulator = (): Accumulator => ({ days: 0, sleep: [], stress: [], weight: [], moods: new Map() })

function average(values: number[]) {
  return values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null
}

/**
 * Builds one period of the chosen range. `offset` 0 is the period ending
 * today; -1 the one before it, and so on. "All time" ignores the offset.
 */
export function buildTrendPeriod(days: DayLog[], range: RangeKey, offset = 0, now = new Date()): TrendPeriod {
  const earliest = days[0]?.day ?? null
  const window = windowFor(range, range === 'all' ? 0 : Math.min(0, offset), now, earliest)
  const starts = window.starts.map((date) => date.getTime())
  const endTime = window.end.getTime()
  const accumulators = window.starts.map(emptyAccumulator)
  const total = emptyAccumulator()

  for (const { day, log } of days) {
    const index = bucketIndex(starts, endTime, day.getTime())
    if (index === -1) continue
    for (const target of [accumulators[index], total]) {
      target.days += 1
      if (typeof log.sleepHours === 'number') target.sleep.push(log.sleepHours)
      if (typeof log.stressLevel === 'number') target.stress.push(log.stressLevel)
      if (typeof log.weightKg === 'number') target.weight.push(log.weightKg)
      moodsOf(log).forEach((mood) => target.moods.set(mood, (target.moods.get(mood) ?? 0) + 1))
    }
  }

  const spansYears = window.starts[0].getFullYear() !== addDays(window.end, -1).getFullYear()
  const today = startOfDay(now)
  const buckets = window.starts.map((start, index) => {
    const end = window.starts[index + 1] ?? window.end
    // Days still in the future do not count toward "days in bucket".
    const countedEnd = end.getTime() > today.getTime() + DAY_MS ? addDays(today, 1) : end
    const accumulator = accumulators[index]
    return {
      start,
      end,
      ...bucketLabels(window.unit, start, end, spansYears),
      daysLogged: accumulator.days,
      daysInBucket: Math.max(0, daysBetween(start, countedEnd)),
      avgSleep: average(accumulator.sleep),
      avgStress: average(accumulator.stress),
      avgWeight: average(accumulator.weight),
      topMood: topOf(accumulator.moods),
    }
  })

  const periodStart = window.starts[0]
  const countedPeriodEnd = window.end.getTime() > today.getTime() + DAY_MS ? addDays(today, 1) : window.end
  return {
    range,
    unit: window.unit,
    start: periodStart,
    end: window.end,
    label: periodLabel(periodStart, window.end),
    buckets,
    daysLogged: total.days,
    daysInPeriod: Math.max(0, daysBetween(periodStart, countedPeriodEnd)),
    avgSleep: average(total.sleep),
    avgStress: average(total.stress),
    avgWeight: average(total.weight),
    topMood: topOf(total.moods),
    hasPrevious: range !== 'all' && earliest !== null && earliest.getTime() < periodStart.getTime(),
    hasNext: range !== 'all' && offset < 0,
    isEmpty: total.days === 0,
  }
}

/** Offset of the most recent period that contains a log, or null with no logs. */
export function latestDataOffset(days: DayLog[], range: RangeKey, now = new Date()) {
  const latest = days[days.length - 1]?.day
  if (!latest || range === 'all') return days.length ? 0 : null
  const today = startOfDay(now)
  if (range === '7d' || range === '30d') {
    const length = range === '7d' ? 7 : 30
    return -Math.floor(daysBetween(latest, today) / length)
  }
  if (range === '90d') {
    const weeks = Math.round((startOfWeek(today).getTime() - startOfWeek(latest).getTime()) / (7 * DAY_MS))
    return -Math.floor(weeks / 13)
  }
  const months = (today.getFullYear() - latest.getFullYear()) * 12 + today.getMonth() - latest.getMonth()
  return -Math.floor(months / 12)
}
