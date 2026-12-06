import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  buildTrendPeriod,
  latestDataOffset,
  logsByDay,
  rangeOptions,
  type RangeKey,
  type TrendBucket,
  type TrendPeriod,
} from '../engines/trendAggregation'
import { useElementWidth } from '../hooks/useElementWidth'
import type { DailyLogRecord } from '../types/monitoring'
import { EmptyState, Panel, SecondaryButton, SegmentedControl } from './ui'

const unitWord = { day: 'day', week: 'week', month: 'month', year: 'year' } as const

function formatAverage(value: number | null, suffix: string) {
  return value === null ? '—' : `${value}${suffix}`
}

/**
 * Bar chart of one averaged measure per bucket. Buckets with no value are
 * drawn as an empty slot so gaps in logging stay visible.
 */
function BucketBarChart({
  buckets,
  title,
  unit,
  axisMax,
  ticks,
  valueOf,
  barClass,
  unitWordForBucket,
}: {
  buckets: TrendBucket[]
  title: string
  unit: string
  axisMax: number
  ticks: number[]
  valueOf: (bucket: TrendBucket) => number | null
  barClass: string
  unitWordForBucket: string
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const titleId = useId()
  const height = 150
  const margin = { top: 10, right: 4, bottom: 24, left: 34 }
  const plotWidth = Math.max(10, width - margin.left - margin.right)
  const plotHeight = height - margin.top - margin.bottom
  const slot = plotWidth / buckets.length
  const barWidth = Math.max(2, Math.min(28, slot * 0.62))
  const y = (value: number) => plotHeight - (Math.min(value, axisMax) / axisMax) * plotHeight
  // Show as many x labels as fit without overlapping (about 44px each).
  const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.max(1, Math.floor(plotWidth / 44))))
  const withValues = buckets.filter((bucket) => valueOf(bucket) !== null).length

  return (
    <figure className="min-w-0">
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold text-slate-900">{title}</span>
        <span className="text-xs text-slate-500">
          Average per {unitWordForBucket}, {unit}
        </span>
      </figcaption>
      <div className="mt-2" ref={ref}>
        <svg aria-labelledby={titleId} className="block overflow-visible" height={height} role="img" width={width}>
          <title id={titleId}>
            {`${title}: average per ${unitWordForBucket}. ${withValues} of ${buckets.length} ${unitWordForBucket}s have a value.`}
          </title>
          <g transform={`translate(${margin.left},${margin.top})`}>
            {ticks.map((tick) => (
              <g key={tick} transform={`translate(0,${y(tick)})`}>
                <line className="stroke-slate-200" x2={plotWidth} />
                <text className="fill-slate-500 text-[11px] tabular-nums" dominantBaseline="middle" textAnchor="end" x={-6}>
                  {tick}
                </text>
              </g>
            ))}
            {buckets.map((bucket, index) => {
              const value = valueOf(bucket)
              const x = index * slot + (slot - barWidth) / 2
              return (
                <g key={bucket.start.toISOString()}>
                  {value === null ? (
                    <rect className="fill-none stroke-slate-300" height={4} rx={1} strokeDasharray="2 2" width={barWidth} x={x} y={plotHeight - 4}>
                      <title>{`${bucket.fullLabel}: no ${bucket.daysLogged ? 'value logged' : 'log'}`}</title>
                    </rect>
                  ) : (
                    <rect className={barClass} height={Math.max(2, plotHeight - y(value))} rx={Math.min(3, barWidth / 3)} width={barWidth} x={x} y={y(value)}>
                      <title>{`${bucket.fullLabel}: ${value} ${unit} (${bucket.daysLogged} day${bucket.daysLogged === 1 ? '' : 's'} logged)`}</title>
                    </rect>
                  )}
                  {index === buckets.length - 1 || (index % labelEvery === 0 && buckets.length - 1 - index >= Math.ceil(labelEvery / 2)) ? (
                    <text
                      className="fill-slate-500 text-[11px] tabular-nums"
                      textAnchor={index === 0 ? 'start' : index === buckets.length - 1 ? 'end' : 'middle'}
                      x={index === 0 ? 0 : index === buckets.length - 1 ? plotWidth : x + barWidth / 2}
                      y={plotHeight + 17}
                    >
                      {bucket.label}
                    </text>
                  ) : null}
                </g>
              )
            })}
            <line className="stroke-slate-300" x2={plotWidth} y1={plotHeight} y2={plotHeight} />
          </g>
        </svg>
      </div>
    </figure>
  )
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[12px] border border-slate-200 bg-slate-50 p-3">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-1 truncate text-lg font-semibold tabular-nums text-slate-950">{value}</dd>
    </div>
  )
}

function PeriodTable({ period }: { period: TrendPeriod }) {
  return (
    <details className="mt-4 text-sm">
      <summary className="cursor-pointer font-medium text-slate-700">Show values</summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-white">
            <tr className="text-xs text-slate-500">
              <th className="py-1 pr-3 font-medium" scope="col">{unitWord[period.unit][0].toUpperCase() + unitWord[period.unit].slice(1)}</th>
              <th className="py-1 pr-3 font-medium" scope="col">Days logged</th>
              <th className="py-1 pr-3 font-medium" scope="col">Sleep (h)</th>
              <th className="py-1 pr-3 font-medium" scope="col">Stress (1–10)</th>
              <th className="py-1 font-medium" scope="col">Top mood</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {[...period.buckets].reverse().map((bucket) => (
              <tr className={bucket.daysLogged ? '' : 'text-slate-400'} key={bucket.start.toISOString()}>
                <td className="py-1.5 pr-3">{bucket.fullLabel}</td>
                <td className="py-1.5 pr-3 tabular-nums">
                  {bucket.daysLogged} / {bucket.daysInBucket}
                </td>
                <td className="py-1.5 pr-3 tabular-nums">{bucket.avgSleep ?? '—'}</td>
                <td className="py-1.5 pr-3 tabular-nums">{bucket.avgStress ?? '—'}</td>
                <td className="py-1.5">{bucket.topMood ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** Dashboard panel: daily-log averages over a week, month, quarter, year, or all time. */
export function MonitoringTrends({ logs, now }: { logs: DailyLogRecord[]; now?: Date }) {
  const [range, setRange] = useState<RangeKey>('7d')
  const [offset, setOffset] = useState(0)
  const days = useMemo(() => logsByDay(logs), [logs])
  const period = useMemo(() => buildTrendPeriod(days, range, offset, now), [days, range, offset, now])
  const latestOffset = useMemo(() => latestDataOffset(days, range, now), [days, range, now])
  const bucketWord = unitWord[period.unit]
  const sleepMax = Math.max(12, Math.ceil(Math.max(0, ...period.buckets.map((bucket) => bucket.avgSleep ?? 0)) / 2) * 2)

  return (
    <Panel
      action={
        <Link className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-700 hover:underline" to="/daily">
          Log today
          <ArrowRight size={15} />
        </Link>
      }
      description="Averages of what you logged. A summary for your own tracking, not a health assessment."
      title="Your daily log trends"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedControl
          label="Time range"
          onChange={(next) => {
            setRange(next)
            setOffset(0)
          }}
          options={rangeOptions}
          value={range}
        />
        {range !== 'all' ? (
          <div className="flex items-center gap-1">
            <SecondaryButton
              aria-label="Previous period"
              className="min-h-9 px-2"
              disabled={!period.hasPrevious}
              onClick={() => setOffset((current) => current - 1)}
            >
              <ChevronLeft aria-hidden="true" size={17} />
            </SecondaryButton>
            <p aria-live="polite" className="min-w-[11rem] text-center text-sm font-medium tabular-nums text-slate-700">
              {period.label}
            </p>
            <SecondaryButton
              aria-label="Next period"
              className="min-h-9 px-2"
              disabled={!period.hasNext}
              onClick={() => setOffset((current) => Math.min(0, current + 1))}
            >
              <ChevronRight aria-hidden="true" size={17} />
            </SecondaryButton>
          </div>
        ) : (
          <p aria-live="polite" className="text-sm font-medium tabular-nums text-slate-700">
            {days.length ? period.label : 'No logs yet'}
          </p>
        )}
      </div>

      {days.length === 0 ? (
        <div className="mt-4">
          <EmptyState title="No daily logs yet">
            Save a daily log to see your sleep, stress, and mood here. Each day you log adds to the chart.
          </EmptyState>
        </div>
      ) : period.isEmpty ? (
        <div className="mt-4">
          <EmptyState title={`Nothing logged ${offset === 0 ? 'in this period' : `from ${period.label}`}`}>
            <p>Logs from other dates are kept; pick another range or period to see them.</p>
            {latestOffset !== null && latestOffset !== offset ? (
              <button
                className="mt-2 inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline"
                onClick={() => setOffset(latestOffset)}
                type="button"
              >
                Show my most recent logs
                <ArrowRight aria-hidden="true" size={15} />
              </button>
            ) : null}
          </EmptyState>
        </div>
      ) : (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <SummaryStat label="Days logged" value={`${period.daysLogged} / ${period.daysInPeriod}`} />
            <SummaryStat label="Avg. sleep" value={formatAverage(period.avgSleep, ' h')} />
            <SummaryStat label="Avg. stress" value={formatAverage(period.avgStress, ' / 10')} />
            <SummaryStat label="Most logged mood" value={period.topMood ?? '—'} />
          </dl>
          <div className="mt-5 grid gap-6 md:grid-cols-2">
            <BucketBarChart
              axisMax={sleepMax}
              barClass="fill-indigo-500"
              buckets={period.buckets}
              ticks={[0, sleepMax / 2, sleepMax]}
              title="Sleep"
              unit="hours"
              unitWordForBucket={bucketWord}
              valueOf={(bucket) => bucket.avgSleep}
            />
            <BucketBarChart
              axisMax={10}
              barClass="fill-amber-400"
              buckets={period.buckets}
              ticks={[0, 5, 10]}
              title="Stress"
              unit="1–10 scale"
              unitWordForBucket={bucketWord}
              valueOf={(bucket) => bucket.avgStress}
            />
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            Dashed slots are {bucketWord}s with nothing logged.
            {period.avgWeight !== null ? ` Average logged weight this period: ${period.avgWeight} kg.` : ''}
          </p>
          <PeriodTable period={period} />
        </>
      )}
    </Panel>
  )
}
