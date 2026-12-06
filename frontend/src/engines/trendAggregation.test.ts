import { describe, expect, it } from 'vitest'
import type { DailyLogRecord } from '../types/monitoring'
import { buildTrendPeriod, latestDataOffset, logsByDay } from './trendAggregation'

const now = new Date(2026, 11, 6, 15, 0) // Sun 6 Dec 2026, local time

function log(daysAgo: number, overrides: Partial<DailyLogRecord> = {}, from = now): DailyLogRecord {
  const date = new Date(from)
  date.setDate(date.getDate() - daysAgo)
  date.setHours(9, 0, 0, 0)
  return {
    logId: `log-${daysAgo}-${Math.random()}`,
    date: date.toISOString(),
    createdAt: date.toISOString(),
    foodNotes: '',
    exercise: '',
    sleepHours: 7,
    mood: 'Calm',
    stressLevel: 4,
    cycleEvent: '',
    weightKg: null,
    medicationAdherence: '',
    symptomsNote: '',
    ...overrides,
  }
}

describe('trendAggregation', () => {
  it('handles no data at all', () => {
    const period = buildTrendPeriod([], '7d', 0, now)
    expect(period.isEmpty).toBe(true)
    expect(period.buckets).toHaveLength(7)
    expect(period.buckets.every((bucket) => bucket.avgSleep === null && bucket.daysLogged === 0)).toBe(true)
    expect(period.hasPrevious).toBe(false)
    expect(period.hasNext).toBe(false)
    expect(latestDataOffset([], '30d', now)).toBeNull()
    expect(buildTrendPeriod([], 'all', 0, now).buckets).toHaveLength(1)
  })

  it('builds daily buckets for the last week with averages and gaps', () => {
    const days = logsByDay([
      log(0, { sleepHours: 8, stressLevel: 2, mood: 'Good, Calm' }),
      log(2, { sleepHours: 6, stressLevel: 6, mood: 'Calm' }),
      log(10),
    ])
    const period = buildTrendPeriod(days, '7d', 0, now)

    expect(period.unit).toBe('day')
    expect(period.daysLogged).toBe(2)
    expect(period.daysInPeriod).toBe(7)
    expect(period.avgSleep).toBe(7)
    expect(period.avgStress).toBe(4)
    expect(period.topMood).toBe('Calm')
    expect(period.buckets[6].avgSleep).toBe(8)
    expect(period.buckets[5].avgSleep).toBeNull()
    expect(period.hasPrevious).toBe(true)
  })

  it('keeps one log per day, the most recently saved', () => {
    const earlier = log(1, { sleepHours: 4 })
    const later = { ...log(1, { sleepHours: 9 }), createdAt: new Date(now.getTime() + 1000).toISOString() }
    const period = buildTrendPeriod(logsByDay([later, earlier]), '7d', 0, now)
    expect(period.daysLogged).toBe(1)
    expect(period.avgSleep).toBe(9)
  })

  it('uses weekly buckets for 3 months and monthly for a year', () => {
    const days = logsByDay(Array.from({ length: 120 }, (_, index) => log(index)))
    const quarter = buildTrendPeriod(days, '90d', 0, now)
    expect(quarter.unit).toBe('week')
    expect(quarter.buckets).toHaveLength(13)
    expect(quarter.buckets.every((bucket) => bucket.daysLogged > 0)).toBe(true)

    const year = buildTrendPeriod(days, '12m', 0, now)
    expect(year.unit).toBe('month')
    expect(year.buckets).toHaveLength(12)
    expect(year.buckets[11].label).toMatch(/Dec/)
    expect(year.buckets[0].daysLogged).toBe(0)
  })

  it('pages back through earlier periods and finds the latest data', () => {
    const days = logsByDay([log(40), log(45)])
    const current = buildTrendPeriod(days, '7d', 0, now)
    expect(current.isEmpty).toBe(true)

    const offset = latestDataOffset(days, '7d', now)!
    expect(offset).toBeLessThan(0)
    const withData = buildTrendPeriod(days, '7d', offset, now)
    expect(withData.isEmpty).toBe(false)
    expect(withData.hasNext).toBe(true)
  })

  it('switches all time to yearly buckets for long histories and stays fast', () => {
    const logs = Array.from({ length: 365 * 6 }, (_, index) => log(index, { sleepHours: 5 + (index % 4) }))
    const started = performance.now()
    const days = logsByDay(logs)
    const all = buildTrendPeriod(days, 'all', 0, now)
    const elapsed = performance.now() - started

    expect(all.unit).toBe('year')
    expect(all.buckets.length).toBeGreaterThanOrEqual(6)
    expect(all.daysLogged).toBe(365 * 6)
    expect(all.avgSleep).toBeCloseTo(6.5, 0)
    expect(elapsed).toBeLessThan(500)
    expect(all.hasPrevious).toBe(false)
  })

  it('uses monthly buckets for all time up to three years', () => {
    const all = buildTrendPeriod(logsByDay([log(400), log(0)]), 'all', 0, now)
    expect(all.unit).toBe('month')
    expect(all.buckets.length).toBeGreaterThan(12)
    expect(all.buckets.filter((bucket) => bucket.daysLogged > 0)).toHaveLength(2)
  })

  it('ignores logs with invalid dates', () => {
    const broken = { ...log(0), date: 'not a date' }
    expect(logsByDay([broken])).toHaveLength(0)
  })
})
