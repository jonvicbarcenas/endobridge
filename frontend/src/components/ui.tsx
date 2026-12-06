import { AlertTriangle, Check, CheckCircle2, ChevronLeft, ChevronRight, Info } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Fragment, useEffect, useId, useRef, useState } from 'react'

export const fieldControlClass =
  'min-h-11 w-full rounded-[10px] border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none transition focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100 disabled:cursor-not-allowed disabled:bg-slate-100'

export function Panel({
  title,
  description,
  children,
  action,
  className = '',
}: {
  title: string
  description?: ReactNode
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <section className={`rounded-[14px] border border-slate-300/70 bg-white p-5 shadow-md shadow-slate-300/40 sm:p-6 ${className}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-950">
            <span aria-hidden="true" className="h-4 w-1 shrink-0 rounded-full bg-indigo-500" />
            {title}
          </h2>
          {description ? (
            <p className="mt-1 max-w-[70ch] text-sm leading-6 text-slate-600">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

type NoticeTone = 'info' | 'success' | 'warning' | 'error'

/**
 * Inline message for the result of an action. Errors are announced
 * assertively; everything else politely.
 */
export function Notice({
  tone = 'info',
  children,
  className = '',
}: {
  tone?: NoticeTone
  children: ReactNode
  className?: string
}) {
  const toneClass = {
    info: 'border-slate-200 bg-slate-50 text-slate-800',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-rose-200 bg-rose-50 text-rose-900',
  }[tone]
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle

  return (
    <div
      className={`flex items-start gap-2 rounded-[12px] border px-3 py-2.5 text-sm leading-6 ${toneClass} ${className}`}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <Icon aria-hidden="true" className="mt-1 shrink-0" size={16} />
      <div className="min-w-0">{children}</div>
    </div>
  )
}

export interface StepDefinition {
  id: string
  title: string
  /** Shown under the title on wide screens. */
  summary?: string
}

export type StepStatus = 'complete' | 'current' | 'upcoming' | 'error'

/**
 * Step indicator for multi-page forms. Steps already reached can be revisited
 * by clicking them; later steps unlock through the Next button so each step is
 * validated in order.
 */
export function Stepper({
  steps,
  currentIndex,
  statusFor,
  onSelect,
  label,
}: {
  steps: StepDefinition[]
  currentIndex: number
  statusFor?: (index: number) => StepStatus
  onSelect?: (index: number) => void
  label: string
}) {
  const current = steps[currentIndex]
  const percent = steps.length > 1 ? Math.round((currentIndex / (steps.length - 1)) * 100) : 100

  return (
    <nav aria-label={label}>
      <div className="flex items-baseline justify-between gap-3 sm:hidden">
        <p className="text-sm font-semibold text-slate-950">{current?.title}</p>
        <p className="shrink-0 text-xs font-medium tabular-nums text-slate-500">
          Step {currentIndex + 1} of {steps.length}
        </p>
      </div>
      <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 sm:hidden">
        <div className="h-full rounded-full bg-indigo-600 transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
      </div>
      <ol className="hidden gap-2 sm:grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((step, index) => {
          const status = statusFor?.(index) ?? (index < currentIndex ? 'complete' : index === currentIndex ? 'current' : 'upcoming')
          const reachable = Boolean(onSelect) && (status === 'complete' || status === 'error' || index <= currentIndex)
          const barClass = {
            complete: 'bg-indigo-600',
            current: 'bg-indigo-400',
            upcoming: 'bg-slate-200',
            error: 'bg-rose-500',
          }[status]
          const content = (
            <>
              <span aria-hidden="true" className={`block h-1.5 rounded-full ${barClass}`} />
              <span className="mt-2 flex items-center gap-1.5 text-xs font-semibold tabular-nums text-slate-500">
                {status === 'complete' ? <Check aria-hidden="true" className="text-indigo-700" size={13} /> : null}
                {status === 'error' ? <AlertTriangle aria-hidden="true" className="text-rose-600" size={13} /> : null}
                Step {index + 1}
              </span>
              <span className={`mt-0.5 block truncate text-sm font-semibold ${status === 'current' ? 'text-slate-950' : 'text-slate-600'}`}>
                {step.title}
              </span>
            </>
          )
          return (
            <li key={step.id} className="min-w-0">
              {reachable ? (
                <button
                  aria-current={status === 'current' ? 'step' : undefined}
                  aria-label={`Step ${index + 1}: ${step.title}${status === 'complete' ? ' (done)' : status === 'error' ? ' (needs attention)' : ''}`}
                  className="w-full rounded-[10px] p-1 text-left transition hover:bg-slate-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
                  onClick={() => onSelect?.(index)}
                  type="button"
                >
                  {content}
                </button>
              ) : (
                <div aria-current={status === 'current' ? 'step' : undefined} className="p-1">
                  {content}
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

/** Back / Next row for a step. `final` replaces Next on the last step. */
export function StepNav({
  onBack,
  onNext,
  nextLabel = 'Next',
  final,
  aside,
}: {
  onBack?: () => void
  onNext?: () => void
  nextLabel?: string
  final?: ReactNode
  aside?: ReactNode
}) {
  return (
    <div className="mt-6 flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        {onBack ? (
          <SecondaryButton onClick={onBack}>
            <ChevronLeft aria-hidden="true" size={17} />
            Back
          </SecondaryButton>
        ) : null}
        {aside}
      </div>
      {/* Distinct keys keep Next and the final (submit) button as separate DOM
          nodes. If React reused one <button> and flipped its type to "submit"
          inside the click, the browser would submit the form on that same click
          and skip the review step. */}
      {final ? (
        <Fragment key="final">{final}</Fragment>
      ) : onNext ? (
        <PrimaryButton key="next" onClick={onNext}>
          {nextLabel}
          <ChevronRight aria-hidden="true" size={17} />
        </PrimaryButton>
      ) : null}
    </div>
  )
}

/** On/off switch. Pair it with visible text through `labelledBy` or `label`. */
export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  labelledBy,
  describedBy,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label?: string
  labelledBy?: string
  describedBy?: string
}) {
  return (
    <button
      aria-checked={checked}
      aria-describedby={describedBy}
      aria-label={label}
      aria-labelledby={labelledBy}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'bg-indigo-600' : 'bg-slate-300'
      }`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      role="switch"
      type="button"
    >
      <span
        aria-hidden="true"
        className={`inline-block size-5 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  )
}

/** Single-choice button group (radio semantics), e.g. a date-range picker. */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { value: T; label: string; title?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div
      aria-label={label}
      // Full width on phones, each option sized to its text plus an equal share
      // of the spare room, so every option stays visible without sideways
      // scrolling; a compact inline group from sm up.
      className="flex w-full rounded-[10px] border border-slate-300 bg-slate-50 p-0.5 sm:inline-flex sm:w-auto"
      role="radiogroup"
    >
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            aria-checked={selected}
            className={`min-h-9 flex-auto whitespace-nowrap rounded-[8px] px-1.5 text-[13px] font-semibold transition sm:flex-none sm:px-3 sm:text-sm focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100 ${
              selected ? 'bg-white text-slate-950 shadow-sm shadow-slate-300/60' : 'text-slate-600 hover:text-slate-950'
            }`}
            key={option.value}
            onClick={() => onChange(option.value)}
            role="radio"
            title={option.title}
            type="button"
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export function Pagination({
  page,
  pageCount,
  onPageChange,
  label,
  summary,
  previousLabel = 'Previous',
  nextLabel = 'Next',
}: {
  page: number
  pageCount: number
  onPageChange: (page: number) => void
  label: string
  summary?: ReactNode
  previousLabel?: string
  nextLabel?: string
}) {
  if (pageCount <= 1) return summary ? <p className="mt-4 text-xs text-slate-500">{summary}</p> : null
  return (
    <nav aria-label={label} className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs tabular-nums text-slate-500">{summary ?? `Page ${page + 1} of ${pageCount}`}</p>
      <div className="flex items-center gap-2">
        <SecondaryButton
          className="min-h-9 px-3"
          disabled={page === 0}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft aria-hidden="true" size={16} />
          {previousLabel}
        </SecondaryButton>
        <span className="text-sm font-medium tabular-nums text-slate-700">
          {page + 1} / {pageCount}
        </span>
        <SecondaryButton
          className="min-h-9 px-3"
          disabled={page >= pageCount - 1}
          onClick={() => onPageChange(page + 1)}
        >
          {nextLabel}
          <ChevronRight aria-hidden="true" size={16} />
        </SecondaryButton>
      </div>
    </nav>
  )
}

export function Field({
  label,
  error,
  errorId,
  required = false,
  hint,
  children,
  wrapperClassName = '',
}: {
  label: string
  error?: string
  errorId?: string
  required?: boolean
  hint?: ReactNode
  children: ReactNode
  wrapperClassName?: string
}) {
  return (
    <label className={`block text-sm font-medium text-slate-700 ${wrapperClassName}`}>
      <span className="mb-1 block">
        {label}
        {required ? (
          <>
            <span aria-hidden="true" className="ml-1 text-rose-700">
              *
            </span>
            <span className="sr-only"> required</span>
          </>
        ) : null}
        {hint}
      </span>
      {children}
      {error ? (
        <span className="mt-1 block text-xs font-medium text-rose-700" id={errorId}>
          {error}
        </span>
      ) : null}
    </label>
  )
}

export function PrimaryButton({
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] bg-slate-950 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 focus:outline-none focus:ring-4 focus:ring-slate-300 disabled:cursor-not-allowed disabled:bg-slate-400 ${className}`}
      type="button"
      {...props}
    >
      {children}
    </button>
  )
}

export function SecondaryButton({
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 transition hover:bg-slate-50 focus:outline-none focus:ring-4 focus:ring-slate-200 disabled:cursor-not-allowed disabled:bg-slate-100 ${className}`}
      type="button"
      {...props}
    >
      {children}
    </button>
  )
}

export function StatusBadge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'success' | 'warning' | 'danger'
  children: ReactNode
}) {
  const toneClass = {
    neutral: 'bg-slate-100 text-slate-700',
    success: 'bg-emerald-100 text-emerald-800',
    warning: 'bg-amber-100 text-amber-800',
    danger: 'bg-rose-100 text-rose-800',
  }[tone]

  return (
    <span className={`inline-flex items-center rounded-md px-2 py-1 text-xs font-semibold ${toneClass}`}>
      {children}
    </span>
  )
}

export function EmptyState({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <div className="rounded-[12px] border border-dashed border-slate-300 bg-slate-50 p-4 text-sm">
      <p className="font-semibold text-slate-900">{title}</p>
      <div className="mt-1 leading-6 text-slate-600">{children}</div>
    </div>
  )
}

export function StatCard({
  icon,
  label,
  value,
  detail,
  tone = 'indigo',
}: {
  icon: ReactNode
  label: string
  value: string
  detail: string
  tone?: 'indigo' | 'cyan' | 'emerald' | 'amber'
}) {
  const toneClass = {
    indigo: 'bg-indigo-50 text-indigo-700',
    cyan: 'bg-cyan-50 text-cyan-700',
    emerald: 'bg-emerald-50 text-emerald-700',
    amber: 'bg-amber-50 text-amber-700',
  }[tone]

  return (
    <article className="rounded-[14px] border border-slate-300/70 bg-white p-5 shadow-md shadow-slate-300/40">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-500">{label}</p>
        <div className={`flex size-9 items-center justify-center rounded-full ${toneClass}`}>
          {icon}
        </div>
      </div>
      <p className="mt-4 text-3xl font-semibold leading-9 text-slate-950">{value}</p>
      <p className="mt-1 text-sm text-slate-500">{detail}</p>
    </article>
  )
}

/**
 * Small "what does this mean?" button. Opens on tap or click (so it works on
 * phones, where hover tooltips do not), closes on Escape or an outside tap.
 */
export function InfoTip({ term, children }: { term: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number; width: number } | null>(null)
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const panelId = useId()

  function toggle(button: HTMLButtonElement) {
    if (open) {
      setOpen(false)
      return
    }
    // Fixed positioning, clamped to the viewport, so the note never runs off a phone screen.
    const rect = button.getBoundingClientRect()
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth
    const width = Math.min(288, viewportWidth - 24)
    const left = Math.max(12, Math.min(rect.left - 8, viewportWidth - width - 12))
    setPosition({ top: rect.bottom + 6, left, width })
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    function closeOnScroll() {
      setOpen(false)
    }
    function close(event: MouseEvent | TouchEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('touchstart', close)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', closeOnScroll, { passive: true })
    window.addEventListener('resize', closeOnScroll)
    return () => {
      window.removeEventListener('scroll', closeOnScroll)
      window.removeEventListener('resize', closeOnScroll)
      document.removeEventListener('mousedown', close)
      document.removeEventListener('touchstart', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <span className="relative ml-1 inline-flex align-middle" ref={wrapperRef}>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-label={`What is ${term}?`}
        className="inline-flex size-6 items-center justify-center rounded-full text-indigo-700 transition hover:bg-indigo-50 focus:outline-none focus:ring-4 focus:ring-indigo-100"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          toggle(event.currentTarget)
        }}
        type="button"
      >
        <Info aria-hidden="true" size={15} />
      </button>
      {open && position ? (
        <span
          className="fixed z-50 block rounded-[12px] border border-slate-200 bg-white p-3 text-xs font-normal leading-5 text-slate-700 shadow-lg shadow-slate-300/50"
          id={panelId}
          role="note"
          style={{ top: position.top, left: position.left, width: position.width }}
        >
          <span className="block font-semibold text-slate-950">{term}</span>
          <span className="mt-1 block">{children}</span>
        </span>
      ) : null}
    </span>
  )
}
