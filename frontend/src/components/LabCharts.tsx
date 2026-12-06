import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  biomarkerLabel,
  biomarkerSeries,
  biomarkerUnit,
  defaultBiomarker,
  flagSummaries,
  formatLabValue,
  niceScale,
  spacedTicks,
  positionInRange,
  referenceBandFor,
  type FlagSummary,
  type LabPoint,
  type ReferenceBand,
} from '../engines/labTrendEngine'
import { useElementWidth } from '../hooks/useElementWidth'
import type { BiomarkerKey, LabSession } from '../types/session'
import { EmptyState, Panel, fieldControlClass } from './ui'

const shortDate = (time: number, withYear: boolean) =>
  new Date(time).toLocaleDateString(undefined, withYear ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' })

function bandText(band: ReferenceBand | null, unit: string) {
  if (!band) return 'No general range: this marker varies by lab. Compare it with the range on your report.'
  const range = band.min <= 0 ? `up to ${formatLabValue(band.max)} ${unit}` : `${formatLabValue(band.min)}–${formatLabValue(band.max)} ${unit}`
  return band.source === 'report' ? `Shaded: range from your report, ${range}.` : `Shaded: general reference range, ${range}.`
}

/** Line chart of one biomarker across sessions, with the reference band shaded behind it. */
export function BiomarkerTrendChart({
  biomarker,
  points,
  band,
}: {
  biomarker: BiomarkerKey
  points: LabPoint[]
  band: ReferenceBand | null
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const titleId = useId()
  const unit = points[points.length - 1]?.unit ?? biomarkerUnit(biomarker)
  const compact = width < 420
  const height = compact ? 200 : 240
  const margin = { top: 12, right: compact ? 12 : 20, bottom: 30, left: compact ? 44 : 56 }
  const plotWidth = Math.max(10, width - margin.left - margin.right)
  const plotHeight = height - margin.top - margin.bottom

  const scale = niceScale(points.map((point) => point.value), band)
  const firstTime = points[0]?.time ?? 0
  const lastTime = points[points.length - 1]?.time ?? 1
  const spansYears = new Date(firstTime).getFullYear() !== new Date(lastTime).getFullYear()
  const x = (time: number) =>
    points.length === 1 || lastTime === firstTime ? plotWidth / 2 : ((time - firstTime) / (lastTime - firstTime)) * plotWidth
  const y = (value: number) => plotHeight - ((value - scale.min) / (scale.max - scale.min || 1)) * plotHeight

  const xTicks = spacedTicks(points, (point) => x(point.time), spansYears ? 76 : 52)
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.time).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ')
  const flagged = points.filter((point) => point.isFlagged).length
  const latest = points[points.length - 1]
  const summary = `${biomarkerLabel(biomarker)}: ${points.length} result${points.length === 1 ? '' : 's'} from ${shortDate(firstTime, true)} to ${shortDate(lastTime, true)}. Latest ${formatLabValue(latest.value)} ${unit}. ${flagged} outside the range.`

  return (
    <figure>
      <div ref={ref}>
        <svg aria-labelledby={titleId} className="block overflow-visible" height={height} role="img" width={width}>
          <title id={titleId}>{summary}</title>
          <g transform={`translate(${margin.left},${margin.top})`}>
            {band && band.max > scale.min && band.min < scale.max ? (
              <rect
                className="fill-emerald-100"
                height={Math.max(1, y(Math.max(band.min, scale.min)) - y(Math.min(band.max, scale.max)))}
                width={plotWidth}
                x={0}
                y={y(Math.min(band.max, scale.max))}
              />
            ) : null}
            {scale.ticks.map((tick) => (
              <g key={tick} transform={`translate(0,${y(tick)})`}>
                <line className="stroke-slate-200" x2={plotWidth} />
                <text className="fill-slate-500 text-[11px] tabular-nums" dominantBaseline="middle" textAnchor="end" x={-8}>
                  {formatLabValue(tick)}
                </text>
              </g>
            ))}
            <text className="fill-slate-500 text-[11px]" textAnchor="start" transform={`translate(${-margin.left + 2},-2)`}>
              {unit}
            </text>
            {xTicks.map((point) => (
              <text
                className="fill-slate-500 text-[11px] tabular-nums"
                key={point.sessionId}
                textAnchor={x(point.time) < 30 ? 'start' : x(point.time) > plotWidth - 30 ? 'end' : 'middle'}
                x={x(point.time)}
                y={plotHeight + 20}
              >
                {shortDate(point.time, spansYears)}
              </text>
            ))}
            <line className="stroke-slate-300" x2={plotWidth} y1={plotHeight} y2={plotHeight} />
            {points.length > 1 ? <path className="stroke-indigo-500" d={path} fill="none" strokeLinejoin="round" strokeWidth={2} /> : null}
            {points.map((point) => (
              <circle
                className={point.isFlagged ? 'fill-rose-600 stroke-white' : 'fill-white stroke-indigo-600'}
                cx={x(point.time)}
                cy={y(point.value)}
                key={point.sessionId}
                r={point.isFlagged ? 5 : 4}
                strokeWidth={2}
              >
                <title>{`${new Date(point.time).toLocaleDateString()}: ${formatLabValue(point.value)} ${point.unit}${point.isFlagged ? ` (${point.direction === 'low' ? 'below' : 'above'} range)` : ''}`}</title>
              </circle>
            ))}
          </g>
        </svg>
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-full border-2 border-indigo-600 bg-white" /> Result
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-full bg-rose-600" /> Outside range
        </span>
        <span className="inline-flex items-center gap-1.5">
          {band ? <span aria-hidden="true" className="h-2.5 w-4 rounded-sm bg-emerald-100" /> : null}
          {bandText(band, unit)}
        </span>
      </figcaption>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer font-medium text-slate-700">Show values</summary>
        <table className="mt-2 w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-slate-500">
              <th className="py-1 font-medium" scope="col">Date</th>
              <th className="py-1 font-medium" scope="col">Value ({unit})</th>
              <th className="py-1 font-medium" scope="col">Compared with range</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {[...points].reverse().map((point) => (
              <tr key={point.sessionId}>
                <td className="py-1.5">
                  <Link className="text-indigo-700 hover:underline" to={`/history/${point.sessionId}`}>
                    {new Date(point.time).toLocaleDateString()}
                  </Link>
                </td>
                <td className="py-1.5 tabular-nums">{formatLabValue(point.value)}</td>
                <td className={`py-1.5 ${point.isFlagged ? 'font-medium text-rose-700' : 'text-slate-600'}`}>
                  {point.isFlagged ? (point.direction === 'low' ? 'Below range' : 'Above range') : band || point.referenceMax !== undefined ? 'Within range' : 'No range to compare'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}

/** Horizontal bars: how many results for each marker were above or below range. */
export function FlagFrequencyChart({ summaries }: { summaries: FlagSummary[] }) {
  const flaggedMarkers = summaries.filter((summary) => summary.high + summary.low > 0)
  if (flaggedMarkers.length === 0) {
    return <p className="text-sm text-slate-600">No saved result has been outside its range.</p>
  }
  return (
    <ul className="space-y-3">
      {flaggedMarkers.map((summary) => {
        const highShare = (summary.high / summary.total) * 100
        const lowShare = (summary.low / summary.total) * 100
        return (
          <li key={summary.key}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-medium text-slate-900">{summary.label}</span>
              <span className="shrink-0 tabular-nums text-slate-600">
                {summary.high + summary.low} of {summary.total} outside
              </span>
            </div>
            <div
              aria-label={`${summary.label}: ${summary.high} above, ${summary.low} below, ${summary.total - summary.high - summary.low} within range, of ${summary.total} results`}
              className="mt-1 flex h-2.5 overflow-hidden rounded-full bg-slate-100"
              role="img"
            >
              <span className="h-full bg-rose-500" style={{ width: `${highShare}%` }} />
              <span className="h-full bg-amber-400" style={{ width: `${lowShare}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** History page panel: pick a marker to see its trend, plus how often each marker was flagged. */
export function LabTrendsPanel({ sessions }: { sessions: LabSession[] }) {
  const series = useMemo(() => biomarkerSeries(sessions), [sessions])
  const summaries = useMemo(() => flagSummaries(sessions), [sessions])
  const [selected, setSelected] = useState<BiomarkerKey | null>(null)
  const selectId = useId()
  const active = selected && series.has(selected) ? selected : defaultBiomarker(series, summaries)
  const points = active ? series.get(active) ?? [] : []
  const band = active ? referenceBandFor(active, points) : null

  return (
    <Panel
      description="Each saved lab session adds a point. Ranges are general references, not a diagnosis; review results with your care team."
      title="Lab results over time"
    >
      {!active ? (
        <EmptyState title="No lab results to chart yet">Save a lab session and its values will be charted here.</EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="min-w-0">
            <label className="block max-w-sm text-sm font-medium text-slate-700" htmlFor={selectId}>
              Biomarker
            </label>
            <select
              className={`${fieldControlClass} mt-1 max-w-sm`}
              id={selectId}
              onChange={(event) => setSelected(event.target.value as BiomarkerKey)}
              value={active}
            >
              {[...series.keys()]
                .sort((left, right) => biomarkerLabel(left).localeCompare(biomarkerLabel(right)))
                .map((key) => (
                  <option key={key} value={key}>
                    {biomarkerLabel(key)} ({series.get(key)?.length ?? 0})
                  </option>
                ))}
            </select>
            <div className="mt-4">
              {points.length === 1 ? (
                <p className="mb-2 text-sm text-slate-600">Only one result so far. Add another session to see a trend.</p>
              ) : null}
              <BiomarkerTrendChart band={band} biomarker={active} key={active} points={points} />
            </div>
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-950">Results outside range, by marker</h3>
            <p className="mb-3 mt-1 flex flex-wrap gap-x-3 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2.5 rounded-sm bg-rose-500" /> Above
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2.5 rounded-sm bg-amber-400" /> Below
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2.5 rounded-sm bg-slate-200" /> Within
              </span>
            </p>
            <FlagFrequencyChart summaries={summaries} />
          </div>
        </div>
      )}
    </Panel>
  )
}

/** One session's values placed on their reference ranges. */
export function ResultRangeBars({ session }: { session: LabSession }) {
  const entries = Object.entries(session.biomarkers ?? {})
    .filter(([, entry]) => entry && typeof entry.value === 'number')
    .map(([key, entry]) => ({ key: key as BiomarkerKey, entry: entry! }))
  if (entries.length === 0) return <EmptyState title="No values in this session">Lab values you enter will appear here.</EmptyState>

  return (
    <ul className="grid gap-x-8 gap-y-5 md:grid-cols-2">
      {entries.map(({ key, entry }) => {
        const band = referenceBandFor(key, [entry])
        const position = positionInRange(entry.value, band)
        const scale = niceScale([entry.value], band, 4)
        const toPercent = (value: number) => Math.min(100, Math.max(0, ((value - scale.min) / (scale.max - scale.min || 1)) * 100))
        const statusText =
          position.status === 'above'
            ? 'Above range'
            : position.status === 'below'
              ? 'Below range'
              : position.status === 'within'
                ? 'Within range'
                : 'Lab-specific range'
        return (
          <li key={key}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-sm font-medium text-slate-900">{biomarkerLabel(key)}</span>
              <span className="shrink-0 text-sm tabular-nums text-slate-950">
                <span className="font-semibold">{formatLabValue(entry.value)}</span> <span className="text-slate-500">{entry.unit}</span>
              </span>
            </div>
            <div className="relative mt-2 h-3 rounded-full bg-slate-100" role="img" aria-label={`${biomarkerLabel(key)} ${formatLabValue(entry.value)} ${entry.unit}: ${statusText}. ${bandText(band, entry.unit)}`}>
              {band ? (
                <span
                  className="absolute inset-y-0 rounded-full bg-emerald-200"
                  style={{ left: `${toPercent(band.min)}%`, width: `${Math.max(1, toPercent(band.max) - toPercent(band.min))}%` }}
                />
              ) : null}
              <span
                className={`absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow ${
                  position.status === 'above' || position.status === 'below' ? 'bg-rose-600' : 'bg-indigo-600'
                }`}
                style={{ left: `${toPercent(entry.value)}%` }}
              />
            </div>
            <div className="mt-1 flex justify-between text-[11px] tabular-nums text-slate-500">
              <span>{formatLabValue(scale.min)}</span>
              <span
                className={`font-semibold ${position.status === 'above' || position.status === 'below' ? 'text-rose-700' : position.status === 'within' ? 'text-emerald-700' : 'text-slate-600'}`}
              >
                {statusText}
                {band ? ` (${band.min <= 0 ? `up to ${formatLabValue(band.max)}` : `${formatLabValue(band.min)}–${formatLabValue(band.max)}`})` : ''}
              </span>
              <span>{formatLabValue(scale.max)}</span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
