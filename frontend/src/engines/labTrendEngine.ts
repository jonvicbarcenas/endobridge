import { assayDependentBiomarkers, referenceRanges } from '../config/referenceRanges'
import type { BiomarkerKey, Direction, LabSession } from '../types/session'

/**
 * Shapes saved lab sessions for charts: one series per biomarker, the
 * reference band to draw behind it, and how often each marker was outside its
 * range. Observational only; nothing here interprets results clinically.
 */

export interface LabPoint {
  sessionId: string
  timestamp: string
  time: number
  value: number
  unit: string
  isFlagged: boolean
  direction: Direction
  referenceMin?: number
  referenceMax?: number
}

export interface ReferenceBand {
  min: number
  max: number
  /** Where the band came from: the user's lab report or EndoBridge's general range. */
  source: 'report' | 'general'
}

export interface FlagSummary {
  key: BiomarkerKey
  label: string
  total: number
  high: number
  low: number
}

export function biomarkerLabel(key: BiomarkerKey) {
  return referenceRanges[key]?.label ?? key
}

export function biomarkerUnit(key: BiomarkerKey) {
  return referenceRanges[key]?.unit ?? ''
}

/** Every biomarker with at least one numeric result, oldest result first. */
export function biomarkerSeries(sessions: LabSession[]) {
  const series = new Map<BiomarkerKey, LabPoint[]>()
  sessions.forEach((session) => {
    const time = Date.parse(session.timestamp)
    if (!Number.isFinite(time)) return
    Object.entries(session.biomarkers ?? {}).forEach(([rawKey, entry]) => {
      if (!entry || typeof entry.value !== 'number' || !Number.isFinite(entry.value)) return
      const key = rawKey as BiomarkerKey
      const points = series.get(key) ?? []
      points.push({
        sessionId: session.sessionId,
        timestamp: session.timestamp,
        time,
        value: entry.value,
        unit: entry.unit,
        isFlagged: Boolean(entry.isFlagged),
        direction: entry.direction ?? 'normal',
        referenceMin: entry.referenceMin,
        referenceMax: entry.referenceMax,
      })
      series.set(key, points)
    })
  })
  series.forEach((points) => points.sort((left, right) => left.time - right.time))
  return series
}

/**
 * Band to shade behind a marker. A range printed on the user's own report wins.
 * Assay-dependent markers (testosterone, insulin, thyroid) get no general band
 * because labs differ too much; a lower limit of 0 is drawn as "up to max".
 */
export function referenceBandFor(key: BiomarkerKey, points: Pick<LabPoint, 'referenceMin' | 'referenceMax'>[] = []): ReferenceBand | null {
  const fromReport = [...points]
    .reverse()
    .find((point) => typeof point.referenceMin === 'number' && typeof point.referenceMax === 'number')
  if (fromReport && fromReport.referenceMin! < fromReport.referenceMax!) {
    return { min: fromReport.referenceMin!, max: fromReport.referenceMax!, source: 'report' }
  }
  if (assayDependentBiomarkers.has(key)) return null
  const range = referenceRanges[key]
  if (!range) return null
  return { min: range.clinicalMin, max: range.clinicalMax, source: 'general' }
}

/** How often each marker was outside its range, most-flagged first. */
export function flagSummaries(sessions: LabSession[]): FlagSummary[] {
  const summaries = new Map<BiomarkerKey, FlagSummary>()
  sessions.forEach((session) =>
    Object.entries(session.biomarkers ?? {}).forEach(([rawKey, entry]) => {
      if (!entry || typeof entry.value !== 'number') return
      const key = rawKey as BiomarkerKey
      const summary = summaries.get(key) ?? { key, label: biomarkerLabel(key), total: 0, high: 0, low: 0 }
      summary.total += 1
      if (entry.isFlagged && entry.direction === 'high') summary.high += 1
      if (entry.isFlagged && entry.direction === 'low') summary.low += 1
      summaries.set(key, summary)
    }),
  )
  return [...summaries.values()].sort(
    (left, right) => right.high + right.low - (left.high + left.low) || left.label.localeCompare(right.label),
  )
}

/** Rounded axis bounds and evenly spaced ticks that include the band and every value. */
export function niceScale(values: number[], band: ReferenceBand | null, tickCount = 4) {
  const data = values.filter(Number.isFinite)
  // The band's upper edge is always worth showing. Its lower edge only when it
  // is a real limit: an "up to X" band starts at 0, and stretching the axis to 0
  // would flatten a trend like HbA1c 5.7 → 6.3 into a straight line.
  const bandEdges = band ? [band.max, ...(band.min > 0 ? [band.min] : [])] : []
  const all = [...data, ...bandEdges].filter(Number.isFinite)
  if (all.length === 0) return { min: 0, max: 1, ticks: [0, 1] }
  let min = Math.min(...all)
  let max = Math.max(...all)
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1
    min -= pad
    max += pad
  } else {
    // A little headroom so points do not sit on the plot edge.
    const pad = (max - min) * 0.08
    min -= pad
    max += pad
  }
  const span = max - min
  const rawStep = span / tickCount
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const step = [1, 2, 2.5, 5, 10].map((multiple) => multiple * magnitude).find((candidate) => candidate >= rawStep) ?? rawStep
  // Lab values are never negative; do not draw a negative axis.
  const niceMin = Math.max(Math.min(...all) >= 0 ? 0 : -Infinity, Math.floor(min / step) * step)
  const niceMax = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let tick = niceMin; tick <= niceMax + step / 2; tick += step) ticks.push(Number(tick.toFixed(6)))
  return { min: Number(niceMin.toFixed(6)), max: Number(niceMax.toFixed(6)), ticks }
}

/**
 * Picks which points get a date label so labels never overlap: always the
 * first and last, then any others at least `minGap` pixels from every kept one.
 */
export function spacedTicks<T>(items: T[], position: (item: T) => number, minGap: number) {
  if (items.length <= 2) {
    if (items.length === 2 && Math.abs(position(items[1]) - position(items[0])) < minGap) return [items[items.length - 1]]
    return items
  }
  const kept = [items[0], items[items.length - 1]]
  if (Math.abs(position(kept[1]) - position(kept[0])) < minGap) return [kept[1]]
  for (const item of items.slice(1, -1)) {
    if (kept.every((other) => Math.abs(position(other) - position(item)) >= minGap)) kept.push(item)
  }
  return kept.sort((left, right) => position(left) - position(right))
}

/** Where a value sits relative to its band, for the "this result vs range" bars. */
export function positionInRange(value: number, band: ReferenceBand | null) {
  if (!band) return { status: 'no-range' as const }
  if (value > band.max) return { status: 'above' as const }
  if (value < band.min) return { status: 'below' as const }
  return { status: 'within' as const }
}

/** Choose a sensible first marker to show: most flags, then most results. */
export function defaultBiomarker(series: Map<BiomarkerKey, LabPoint[]>, summaries: FlagSummary[]) {
  const withSeveral = summaries.find((summary) => summary.high + summary.low > 0 && (series.get(summary.key)?.length ?? 0) > 1)
  if (withSeveral) return withSeveral.key
  return [...series.entries()].sort((left, right) => right[1].length - left[1].length)[0]?.[0] ?? null
}

export function formatLabValue(value: number) {
  return Number.isInteger(value) ? value.toString() : value.toFixed(Math.abs(value) < 10 ? 2 : 1).replace(/\.?0+$/, '')
}
