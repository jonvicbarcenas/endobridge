import { describe, expect, it } from 'vitest'
import type { BiomarkerEntryMap, LabSession } from '../types/session'
import {
  biomarkerSeries,
  defaultBiomarker,
  flagSummaries,
  niceScale,
  positionInRange,
  referenceBandFor,
  spacedTicks,
} from './labTrendEngine'

function session(id: string, timestamp: string, biomarkers: BiomarkerEntryMap): LabSession {
  return {
    sessionId: id,
    timestamp,
    status: 'complete',
    biomarkers,
    supplementary: { age: 28 },
    questionnaire: null,
    insightReport: null,
  } as LabSession
}

const ldl = (value: number, isFlagged = value > 129) => ({
  key: 'ldlC' as const,
  value,
  unit: 'mg/dL',
  isPlausible: true,
  isFlagged,
  direction: (isFlagged ? 'high' : 'normal') as 'high' | 'normal',
})

describe('labTrendEngine', () => {
  it('returns nothing to chart for no sessions', () => {
    expect(biomarkerSeries([]).size).toBe(0)
    expect(flagSummaries([])).toEqual([])
    expect(defaultBiomarker(new Map(), [])).toBeNull()
  })

  it('orders each marker oldest first and skips missing values', () => {
    const series = biomarkerSeries([
      session('b', '2026-06-01T00:00:00Z', { ldlC: ldl(150) }),
      session('a', '2026-01-01T00:00:00Z', { ldlC: ldl(110) }),
      session('c', 'garbage', { ldlC: ldl(90) }),
    ])
    expect(series.get('ldlC')!.map((point) => point.value)).toEqual([110, 150])
  })

  it('counts results above and below range per marker, most flagged first', () => {
    const summaries = flagSummaries([
      session('a', '2026-01-01T00:00:00Z', { ldlC: ldl(150) }),
      session('b', '2026-02-01T00:00:00Z', {
        ldlC: ldl(100),
        hdlC: { key: 'hdlC', value: 40, unit: 'mg/dL', isPlausible: true, isFlagged: true, direction: 'low' },
      }),
      session('c', '2026-03-01T00:00:00Z', { ldlC: ldl(160) }),
    ])
    expect(summaries[0]).toMatchObject({ key: 'ldlC', total: 3, high: 2, low: 0 })
    expect(summaries[1]).toMatchObject({ key: 'hdlC', total: 1, low: 1 })
  })

  it('prefers the range printed on the report, and gives none for lab-specific markers', () => {
    expect(referenceBandFor('ldlC')).toEqual({ min: 0, max: 129, source: 'general' })
    expect(referenceBandFor('ldlC', [{ referenceMin: 0, referenceMax: 100 }])).toEqual({ min: 0, max: 100, source: 'report' })
    expect(referenceBandFor('totalTestosterone')).toBeNull()
    expect(referenceBandFor('tsh', [{ referenceMin: 0.5, referenceMax: 5 }])?.source).toBe('report')
  })

  it('places values relative to the band', () => {
    const band = { min: 70, max: 99, source: 'general' as const }
    expect(positionInRange(120, band).status).toBe('above')
    expect(positionInRange(60, band).status).toBe('below')
    expect(positionInRange(80, band).status).toBe('within')
    expect(positionInRange(80, null).status).toBe('no-range')
  })

  it('builds an axis that covers values and the band edge, without going negative', () => {
    const scale = niceScale([150, 180], { min: 0, max: 129, source: 'general' })
    expect(scale.min).toBeGreaterThanOrEqual(0)
    expect(scale.min).toBeLessThanOrEqual(129)
    expect(scale.max).toBeGreaterThanOrEqual(180)
    expect(scale.ticks[0]).toBe(scale.min)
    const flat = niceScale([5], null)
    expect(flat.max).toBeGreaterThan(flat.min)
    expect(niceScale([2, 3], { min: 0, max: 100, source: 'general' }).min).toBe(0)
  })

  it('does not stretch an "up to" range down to zero and flatten the trend', () => {
    const scale = niceScale([5.7, 6.0, 6.3], { min: 0, max: 5.6, source: 'general' })
    expect(scale.min).toBeGreaterThan(4)
    expect(scale.max).toBeGreaterThanOrEqual(6.3)
    expect(scale.min).toBeLessThanOrEqual(5.6)
  })

  it('keeps date labels apart', () => {
    const positions = [0, 40, 80, 300, 560, 590]
    const kept = spacedTicks(positions, (value) => value, 60)
    expect(kept[0]).toBe(0)
    expect(kept[kept.length - 1]).toBe(590)
    kept.slice(1).forEach((value, index) => expect(value - kept[index]).toBeGreaterThanOrEqual(60))
    expect(spacedTicks([10, 20], (value) => value, 60)).toEqual([20])
    expect(spacedTicks([], (value: number) => value, 60)).toEqual([])
  })
})
