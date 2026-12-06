import {
  CalendarDays,
  Check,
  Moon,
  Pill,
  Save,
  Sparkles,
  Trash2,
  Waves,
  X,
} from 'lucide-react'
import type { FormEvent, ReactNode, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  EmptyState,
  Field,
  InfoTip,
  Notice,
  Pagination,
  PrimaryButton,
  SecondaryButton,
  StepNav,
  Stepper,
  fieldControlClass,
  type StepDefinition,
  type StepStatus,
} from '../components/ui'
import { LogCalendar } from '../components/LogCalendar'
import { findGeneralTerm } from '../config/glossary'
import { draftSavedAt, formatSavedAt, usePersistentState } from '../hooks/usePersistentState'
import { useAuth } from '../context/auth'
import { notifyRecordsChanged } from '../context/records'
import type { DailyLogRecord } from '../types/monitoring'

const emptyForm = {
  foodNotes: '',
  exercise: '',
  sleepHours: '',
  mood: '',
  stressLevel: '',
  cycleEvent: '',
  weightKg: '',
  medicationAdherence: '',
  symptomsNote: '',
}

const companionSections = [
  {
    id: 'body',
    title: 'Body signals',
    description: 'Symptoms, cycle notes, and weight context.',
    icon: Waves,
  },
  {
    id: 'rhythm',
    title: 'Daily rhythm',
    description: 'Food notes, movement, and sleep.',
    icon: Moon,
  },
  {
    id: 'mind',
    title: 'Mood & stress',
    description: 'Plain self-monitoring labels only.',
    icon: Sparkles,
  },
  {
    id: 'adherence',
    title: 'Medication note',
    description: 'User-managed adherence context.',
    icon: Pill,
  },
] as const

type CompanionSectionId = (typeof companionSections)[number]['id']
type FormState = typeof emptyForm

function createId() {
  return globalThis.crypto?.randomUUID
    ? `daily-${globalThis.crypto.randomUUID()}`
    : `daily-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function getLocalDateString(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function updateTextList(currentValue: string, nextValue: string) {
  const values = currentValue
    .split(', ')
    .map((value) => value.trim())
    .filter(Boolean)

  if (values.includes(nextValue)) {
    return values.filter((value) => value !== nextValue).join(', ')
  }

  return [...values, nextValue].join(', ')
}

function countCompletedFields(form: FormState) {
  return Object.values(form).filter((value) => value.trim().length > 0).length
}

/** Midday on a past day, so the log stays on that date in any nearby time zone. */
function timestampForDay(day: string, today: string) {
  if (day === today) return new Date().toISOString()
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date, 12).toISOString()
}

/** "Thursday, December 3" (year added when it is not this year). */
function formatDay(day: string, today: string, style: 'long' | 'short' = 'long') {
  const [year, month, date] = day.split('-').map(Number)
  const value = new Date(year, month - 1, date)
  const sameYear = year === Number(today.slice(0, 4))
  return value.toLocaleDateString(undefined, {
    weekday: style === 'long' ? 'long' : 'short',
    month: style === 'long' ? 'long' : 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}

/** Like formatDay, but "today" for today. */
function dayLabel(day: string, today: string, style: 'long' | 'short' = 'long') {
  return day === today ? 'today' : formatDay(day, today, style)
}

function buildDailyLogRecord(form: FormState, day: string, today: string, base?: DailyLogRecord): DailyLogRecord {
  return {
    ...(base ?? {
      logId: createId(),
      date: timestampForDay(day, today),
      createdAt: new Date().toISOString(),
    }),
    foodNotes: form.foodNotes.trim(),
    exercise: form.exercise.trim(),
    sleepHours: form.sleepHours ? Number(form.sleepHours) : null,
    mood: form.mood.trim(),
    stressLevel: form.stressLevel ? Number(form.stressLevel) : null,
    cycleEvent: form.cycleEvent.trim(),
    weightKg: form.weightKg ? Number(form.weightKg) : null,
    medicationAdherence: form.medicationAdherence.trim(),
    symptomsNote: form.symptomsNote.trim(),
  }
}

function formFromLog(log: DailyLogRecord): FormState {
  return {
    foodNotes: log.foodNotes,
    exercise: log.exercise,
    sleepHours: log.sleepHours !== null ? String(log.sleepHours) : '',
    mood: log.mood,
    stressLevel: log.stressLevel !== null ? String(log.stressLevel) : '',
    cycleEvent: log.cycleEvent,
    weightKg: log.weightKg !== null ? String(log.weightKg) : '',
    medicationAdherence: log.medicationAdherence,
    symptomsNote: log.symptomsNote,
  }
}

type FieldErrors = Partial<Record<keyof FormState, string>>

const LOGS_PER_PAGE = 8

const stepFields: Record<CompanionSectionId, (keyof FormState)[]> = {
  body: ['cycleEvent', 'symptomsNote', 'weightKg'],
  rhythm: ['foodNotes', 'exercise', 'sleepHours'],
  mind: ['mood', 'stressLevel'],
  adherence: ['medicationAdherence'],
}

const fieldLabels: Record<keyof FormState, string> = {
  cycleEvent: 'Cycle event',
  symptomsNote: 'Symptoms',
  weightKg: 'Weight',
  foodNotes: 'Food',
  exercise: 'Activity',
  sleepHours: 'Sleep',
  mood: 'Mood',
  stressLevel: 'Stress',
  medicationAdherence: 'Medication note',
}

const dailySteps: StepDefinition[] = [
  ...companionSections.map((section) => ({ id: section.id, title: section.title })),
  { id: 'review', title: 'Review' },
]

/** Checks the same limits the server enforces, so problems show next to the field. */
function dailyLogErrors(form: FormState): FieldErrors {
  const errors: FieldErrors = {}
  const number = (value: string) => (value.trim() === '' ? null : Number(value))

  const weight = number(form.weightKg)
  if (weight !== null && (!Number.isFinite(weight) || weight < 20 || weight > 500)) {
    errors.weightKg = 'Enter a weight from 20 to 500 kg, or leave it blank.'
  }
  const sleep = number(form.sleepHours)
  if (sleep !== null && (!Number.isFinite(sleep) || sleep < 0 || sleep > 24)) {
    errors.sleepHours = 'Enter sleep from 0 to 24 hours, or leave it blank.'
  }
  const stress = number(form.stressLevel)
  if (stress !== null && (!Number.isInteger(stress) || stress < 1 || stress > 10)) {
    errors.stressLevel = 'Choose a stress level from 1 to 10.'
  }
  if (form.mood.length > 500) errors.mood = `Shorten the mood note to 500 characters (now ${form.mood.length}).`
  for (const key of ['foodNotes', 'exercise', 'cycleEvent', 'medicationAdherence', 'symptomsNote'] as const) {
    if (form[key].length > 4000) errors[key] = `Shorten this note to 4,000 characters (now ${form[key].length}).`
  }
  return errors
}

function stepErrors(errors: FieldErrors, stepId: CompanionSectionId) {
  return stepFields[stepId].filter((field) => errors[field])
}

function formatFieldValue(key: keyof FormState, value: string) {
  if (!value.trim()) return ''
  if (key === 'weightKg') return `${value} kg`
  if (key === 'sleepHours') return `${value} hours`
  if (key === 'stressLevel') return `${value} / 10`
  return value
}

export function DailyLogsPage() {
  const { api, token, user } = useAuth()
  const [logs, setLogs] = useState<DailyLogRecord[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  // The form, the step and the log being edited survive a refresh or leaving the page.
  const [form, setForm] = usePersistentState<FormState>(user ? `daily.${user.userId}` : null, emptyForm)
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error' | 'info' | 'warning'; text: string } | null>(null)
  const [editingLog, setEditingLog] = usePersistentState<DailyLogRecord | null>(
    user ? `daily-editing.${user.userId}` : null,
    null,
  )
  const [stepIndex, setStepIndex] = usePersistentState<number>(user ? `daily-step.${user.userId}` : null, 0)
  const todayStr = getLocalDateString(new Date())
  // The day this entry is for. Today by default; a past day picked in the calendar.
  const [storedDay, setLogDay] = usePersistentState<string>(user ? `daily-day.${user.userId}` : null, todayStr)
  const logDay = /^\d{4}-\d{2}-\d{2}$/.test(storedDay) && storedDay <= todayStr ? storedDay : todayStr
  const calendarRef = useRef<HTMLDivElement>(null)
  // Say so when a draft from an earlier visit was restored. Worked out once per
  // account (the user can load after the first render), before any new typing.
  const formKey = user ? `daily.${user.userId}` : null
  const [resume, setResume] = useState<{ key: string | null; at: string | null }>({ key: null, at: null })
  if (resume.key !== formKey) {
    const restored = formKey && JSON.stringify(form) !== JSON.stringify(emptyForm) ? draftSavedAt(formKey) : null
    setResume({ key: formKey, at: restored })
  }
  const [attempted, setAttempted] = useState<Set<number>>(() => new Set())
  const [logPage, setLogPage] = useState(0)
  const [isSaving, setIsSaving] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const loadLogs = useCallback(() => {
    if (!token) return
    api
      .listRecordData<DailyLogRecord>(token, 'daily-logs')
      .then((records) =>
        setLogs(records.sort((left, right) => Date.parse(right.date) - Date.parse(left.date))),
      )
      .catch(() => setLoadFailed(true))
  }, [api, token])

  useEffect(() => {
    loadLogs()
  }, [loadLogs])

  const logsByDate = useMemo(() => {
    const map = new Map<string, DailyLogRecord>()
    for (const log of logs) {
      const key = getLocalDateString(new Date(log.date))
      if (!map.has(key)) map.set(key, log)
    }
    return map
  }, [logs])
  const loggedDates = useMemo(() => new Set(logsByDate.keys()), [logsByDate])
  const todayLog = logsByDate.get(todayStr)
  const dayLog = logsByDate.get(logDay)
  const completedFields = countCompletedFields(form)
  const errors = useMemo(() => dailyLogErrors(form), [form])
  const reviewIndex = companionSections.length
  const currentStep = Math.min(Math.max(0, stepIndex), reviewIndex)
  const activeSection = currentStep < reviewIndex ? companionSections[currentStep].id : null
  const logPageCount = Math.max(1, Math.ceil(logs.length / LOGS_PER_PAGE))
  const currentLogPage = Math.min(logPage, logPageCount - 1)
  const visibleLogs = logs.slice(currentLogPage * LOGS_PER_PAGE, (currentLogPage + 1) * LOGS_PER_PAGE)
  const visibleErrors: FieldErrors = Object.fromEntries(
    companionSections.flatMap((section, index) =>
      attempted.has(index) ? stepFields[section.id].filter((field) => errors[field]).map((field) => [field, errors[field]]) : [],
    ),
  )

  function goTo(index: number) {
    setStepIndex(index)
    window.requestAnimationFrame(() => headingRef.current?.focus())
  }

  /** Validates the current step; returns false and shows errors when something is wrong. */
  function validateCurrent() {
    if (!activeSection) return true
    const problems = stepErrors(errors, activeSection)
    if (problems.length === 0) return true
    setAttempted((current) => new Set(current).add(currentStep))
    setFeedback({ tone: 'error', text: 'Fix the highlighted entry to continue. Every field is optional, so you can also clear it.' })
    return false
  }

  function next() {
    if (!validateCurrent()) return
    setFeedback(null)
    goTo(currentStep + 1)
  }

  async function saveDailyLog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token) return
    if (activeSection) {
      next()
      return
    }

    const badStep = companionSections.findIndex((section) => stepErrors(errors, section.id).length > 0)
    if (badStep !== -1) {
      setAttempted(new Set(companionSections.map((_, index) => index)))
      setFeedback({ tone: 'error', text: `Fix the entry in ${companionSections[badStep].title} before saving.` })
      goTo(badStep)
      return
    }

    setIsSaving(true)
    if (editingLog) {
      const record = buildDailyLogRecord(form, logDay, todayStr, editingLog)

      try {
        await api.updateRecord<DailyLogRecord>(token, 'daily-logs', editingLog.logId, record)
        setLogs((current) =>
          current.map((item) => (item.logId === editingLog.logId ? record : item)),
        )
        resetDraft({ tone: 'success', text: 'Daily wellness log updated.' })
        notifyRecordsChanged()
      } catch {
        setFeedback({ tone: 'error', text: 'The daily log could not be updated. Your entries are kept; check your connection and try again.' })
      } finally {
        setIsSaving(false)
      }
      return
    }

    if (dayLog) {
      setIsSaving(false)
      setFeedback({ tone: 'warning', text: `There is already a log for ${dayLabel(logDay, todayStr)}. Pick that day in the calendar to update it.` })
      return
    }

    const record = buildDailyLogRecord(form, logDay, todayStr)

    try {
      await api.createRecord<DailyLogRecord>(token, 'daily-logs', record)
      setLogs((current) => [record, ...current].sort((left, right) => Date.parse(right.date) - Date.parse(left.date)))
      resetDraft({
        tone: 'success',
        text: logDay === todayStr ? 'Daily wellness log saved to your account.' : `Log for ${dayLabel(logDay, todayStr)} saved to your account.`,
      })
      notifyRecordsChanged()
    } catch {
      setFeedback({ tone: 'error', text: 'The daily log could not be saved. Your entries are kept; check your connection and try again.' })
    } finally {
      setIsSaving(false)
    }
  }

  async function deleteDailyLog(logId: string) {
    if (!token) return
    const confirmed = window.confirm('Delete this wellness log? This cannot be undone.')
    if (!confirmed) return

    try {
      await api.deleteRecord(token, 'daily-logs', logId)
      setLogs((current) => current.filter((item) => item.logId !== logId))
      if (editingLog?.logId === logId) {
        resetDraft({ tone: 'success', text: 'Daily wellness log deleted.' })
      } else {
        setFeedback({ tone: 'success', text: 'Daily wellness log deleted.' })
      }
      notifyRecordsChanged()
    } catch {
      setFeedback({ tone: 'error', text: 'The daily log could not be deleted. Check your connection and try again.' })
    }
  }

  function selectLog(log: DailyLogRecord) {
    setLogDay(getLocalDateString(new Date(log.date)))
    setEditingLog(log)
    setForm(formFromLog(log))
    setFeedback(null)
    setAttempted(new Set())
    goTo(0)
  }

  function resetDraft(nextFeedback: typeof feedback = null) {
    setResume((current) => ({ ...current, at: null }))
    setEditingLog(null)
    setForm(emptyForm)
    setFeedback(nextFeedback)
    setAttempted(new Set())
    setStepIndex(0)
    setLogDay(todayStr)
  }

  /** Calendar pick: open that day's log, or start a new entry for an empty day. */
  function selectDay(day: string) {
    const existing = logsByDate.get(day)
    if (existing) {
      selectLog(existing)
      return
    }
    if (editingLog) {
      // Leaving an edit: start the new day from a blank form.
      setEditingLog(null)
      setForm(emptyForm)
      setAttempted(new Set())
      setStepIndex(0)
    }
    // Otherwise keep anything already typed: it may have been meant for this day.
    setLogDay(day)
    setFeedback(
      day === todayStr ? null : { tone: 'info', text: `Logging for ${dayLabel(day, todayStr)}. Fill in what you remember; everything is optional.` },
    )
    goTo(Math.min(currentStep, reviewIndex))
  }

  function statusFor(index: number): StepStatus {
    if (index === currentStep) return 'current'
    if (index < reviewIndex && attempted.has(index) && stepErrors(errors, companionSections[index].id).length > 0) return 'error'
    return index < currentStep ? 'complete' : 'upcoming'
  }

  const blockedByDay = !editingLog && Boolean(dayLog)
  const dayName = dayLabel(logDay, todayStr)

  return (
    <div className="space-y-6">
      <CompanionHero
        dayName={dayName}
        editing={Boolean(editingLog)}
        hasTodayLog={Boolean(todayLog)}
        isToday={logDay === todayStr}
        onBackToToday={() => resetDraft()}
        onEditToday={() => {
          if (todayLog) selectLog(todayLog)
        }}
        onSkipToday={() =>
          resetDraft({ tone: 'info', text: 'Daily logs are optional. Skipping today does not affect anything else in EndoBridge.' })
        }
      />

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <form noValidate onSubmit={saveDailyLog}>
          <div className="rounded-[14px] border border-slate-300/70 bg-white p-5 shadow-md shadow-slate-300/40 sm:p-6">
            {resume.at ? (
              <Notice className="mb-4" tone="info">
                Picking up where you left off (saved {formatSavedAt(resume.at)}).
              </Notice>
            ) : null}
            <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200 pb-4">
              <p className="flex items-center gap-2 text-sm text-slate-600">
                <CalendarDays aria-hidden="true" className="text-slate-500" size={17} />
                <span>
                  {editingLog ? 'Editing the log for ' : 'Logging for '}
                  <span className="font-semibold text-slate-950">
                    {logDay === todayStr ? `today, ${formatDay(logDay, todayStr, 'short')}` : formatDay(logDay, todayStr, 'short')}
                  </span>
                  <span className="text-slate-500"> · {completedFields} of 9 areas noted</span>
                </span>
              </p>
              <button
                className="text-sm font-semibold text-indigo-700 hover:underline focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
                onClick={() => {
                  calendarRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  calendarRef.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true })
                }}
                type="button"
              >
                Log a different day
              </button>
            </div>
            <Stepper
              currentIndex={currentStep}
              label="Daily log sections"
              onSelect={(index) => {
                if (index < currentStep || validateCurrent()) goTo(index)
              }}
              statusFor={statusFor}
              steps={dailySteps}
            />

            <div className="mt-6">
              {activeSection ? (
                <CompanionSection
                  activeSection={activeSection}
                  errors={visibleErrors}
                  form={form}
                  headingRef={headingRef}
                  setForm={(updater) => {
                    setFeedback(null)
                    setForm(updater)
                  }}
                />
              ) : (
                <DailyLogReview
                  dayName={dayName}
                  editing={Boolean(editingLog)}
                  form={form}
                  headingRef={headingRef}
                  onEdit={(index) => goTo(index)}
                />
              )}
            </div>

            <div aria-live="polite">{feedback ? <Notice className="mt-5" tone={feedback.tone}>{feedback.text}</Notice> : null}</div>
            {blockedByDay && !activeSection ? (
              <Notice className="mt-4" tone="warning">
                {logDay === todayStr ? 'Today already has' : `${dayLabel(logDay, todayStr)} already has`} a saved log. Pick that
                day in the calendar to update it.
              </Notice>
            ) : null}

            <StepNav
              aside={
                <>
                  {activeSection && currentStep < reviewIndex - 1 ? (
                    <button
                      className="text-sm font-semibold text-indigo-700 hover:underline focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
                      onClick={() => {
                        if (validateCurrent()) {
                          setFeedback(null)
                          goTo(reviewIndex)
                        }
                      }}
                      type="button"
                    >
                      Skip to review
                    </button>
                  ) : null}
                  {editingLog ? (
                    <SecondaryButton onClick={() => resetDraft()} type="button">
                      <X size={18} />
                      Cancel edit
                    </SecondaryButton>
                  ) : null}
                </>
              }
              final={
                activeSection ? undefined : (
                  <div className="flex flex-wrap gap-2">
                    {editingLog ? (
                      <button
                        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-rose-200 bg-white px-4 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 focus:outline-none focus:ring-4 focus:ring-rose-100"
                        onClick={() => deleteDailyLog(editingLog.logId)}
                        type="button"
                      >
                        <Trash2 size={18} />
                        Delete log
                      </button>
                    ) : null}
                    <PrimaryButton disabled={blockedByDay || isSaving} type="submit">
                      <Save size={18} />
                      {isSaving ? 'Saving…' : editingLog ? 'Update daily log' : 'Save daily log'}
                    </PrimaryButton>
                  </div>
                )
              }
              nextLabel={currentStep === reviewIndex - 1 ? 'Review' : 'Next'}
              onBack={currentStep > 0 ? () => goTo(currentStep - 1) : undefined}
              onNext={activeSection ? next : undefined}
            />
          </div>
        </form>

        <aside className="space-y-6">
          <section
            aria-labelledby="log-calendar-heading"
            className="rounded-[14px] border border-slate-300/70 bg-white p-5 shadow-md shadow-slate-300/40"
            ref={calendarRef}
          >
            <h2 className="text-sm font-semibold text-slate-950" id="log-calendar-heading">
              Log calendar
            </h2>
            <p className="mt-1 text-sm leading-5 text-slate-600">Missed a day? Pick it to add what you remember. Pick a tinted day to edit it.</p>
            <div className="mt-4">
              <LogCalendar loggedDates={loggedDates} onSelect={selectDay} selectedDate={logDay} today={todayStr} />
            </div>
          </section>

          <section
            aria-labelledby="recent-logs-heading"
            className="rounded-[14px] border border-slate-300/70 bg-white p-5 shadow-md shadow-slate-300/40"
          >
            <h2 className="text-sm font-semibold text-slate-950" id="recent-logs-heading">
              Recent logs
            </h2>
            {loadFailed ? (
              <Notice className="mt-4" tone="error">
                <p>Your logs could not be loaded.</p>
                <button
                  className="mt-1 font-semibold underline"
                  onClick={() => {
                    setLoadFailed(false)
                    loadLogs()
                  }}
                  type="button"
                >
                  Try again
                </button>
              </Notice>
            ) : logs.length === 0 ? (
              <div className="mt-4">
                <EmptyState title="No daily wellness logs yet">
                  Daily logs are optional and do not block lab sessions, reports, reminders, or the
                  dashboard.
                </EmptyState>
              </div>
            ) : (
              <>
                <ul className="mt-3 divide-y divide-slate-100">
                  {visibleLogs.map((log) => (
                    <RecentLogRow
                      isEditing={editingLog?.logId === log.logId}
                      isToday={getLocalDateString(new Date(log.date)) === todayStr}
                      key={log.logId}
                      log={log}
                      onDelete={deleteDailyLog}
                      onSelect={selectLog}
                    />
                  ))}
                </ul>
                <Pagination
                  label="Recent log pages"
                  nextLabel="Older"
                  onPageChange={setLogPage}
                  page={currentLogPage}
                  pageCount={logPageCount}
                  previousLabel="Newer"
                  summary={`${logs.length} logs, newest first`}
                />
              </>
            )}
            <details className="mt-4 border-t border-slate-200 pt-3 text-sm">
              <summary className="cursor-pointer font-medium text-slate-700 hover:text-slate-950">How your daily logs are used</summary>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-5 text-slate-600">
                <li>Each day you save becomes one entry here and in the calendar.</li>
                <li>The Dashboard charts sleep, stress and mood by week, month, or year.</li>
                <li>When you write a report for a lab session, logs from around that time are included as context.</li>
              </ul>
            </details>
          </section>
        </aside>
      </section>
    </div>
  )
}

function DailyLogReview({
  dayName,
  editing,
  form,
  headingRef,
  onEdit,
}: {
  dayName: string
  editing: boolean
  form: FormState
  headingRef: RefObject<HTMLHeadingElement>
  onEdit: (stepIndex: number) => void
}) {
  const noted = countCompletedFields(form)
  return (
    <section aria-labelledby="daily-step-heading">
      <h2 className="text-xl font-semibold text-slate-950 focus:outline-none" id="daily-step-heading" ref={headingRef} tabIndex={-1}>
        {editing ? 'Review your changes' : dayName === 'today' ? 'Review today’s log' : `Review the log for ${dayName}`}
      </h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">
        {noted === 0
          ? 'Nothing noted yet. You can still save an empty check-in, or go back and add something.'
          : 'Check your entries, then save. Blank areas are simply not recorded.'}
      </p>
      <div className="mt-5 space-y-3">
        {companionSections.map((section, index) => (
          <section className="rounded-[12px] border border-slate-200" key={section.id}>
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5">
              <h3 className="text-sm font-semibold text-slate-950">{section.title}</h3>
              <button
                className="text-sm font-semibold text-indigo-700 hover:underline focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
                onClick={() => onEdit(index)}
                type="button"
              >
                Edit<span className="sr-only"> {section.title}</span>
              </button>
            </div>
            <dl className="divide-y divide-slate-100">
              {stepFields[section.id].map((field) => {
                const value = formatFieldValue(field, form[field])
                return (
                  <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 px-4 py-2 text-sm" key={field}>
                    <dt className="text-slate-600">{fieldLabels[field]}</dt>
                    <dd className={`break-words ${value ? 'text-slate-950' : 'text-slate-400'}`}>{value || 'Not noted'}</dd>
                  </div>
                )
              })}
            </dl>
          </section>
        ))}
      </div>
    </section>
  )
}

function CompanionHero({
  dayName,
  editing,
  hasTodayLog,
  isToday,
  onBackToToday,
  onEditToday,
  onSkipToday,
}: {
  dayName: string
  editing: boolean
  hasTodayLog: boolean
  isToday: boolean
  onBackToToday: () => void
  onEditToday: () => void
  onSkipToday: () => void
}) {
  const title = editing
    ? isToday
      ? 'Update today’s check-in'
      : `Update your log for ${dayName}`
    : isToday
      ? 'How is today going?'
      : `How was ${dayName}?`
  return (
    <section className="rounded-[14px] border border-slate-300/70 bg-white p-6 shadow-md shadow-slate-300/40 sm:p-8">
      <h2 className="text-2xl font-semibold leading-8 text-slate-950 sm:text-3xl">{title}</h2>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">
        {isToday
          ? 'Log only what you want to track today.'
          : 'Add what you remember about that day; leave the rest blank.'}{' '}
        EndoBridge stores these notes as self-monitoring context and does not generate treatment, diet, exercise, or
        medication advice.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        {hasTodayLog && !editing && isToday ? (
          <SecondaryButton onClick={onEditToday} type="button">
            <CalendarDays size={17} />
            Edit today’s log
          </SecondaryButton>
        ) : null}
        {isToday && !editing ? (
          <SecondaryButton onClick={onSkipToday} type="button">
            Skip today
          </SecondaryButton>
        ) : null}
        {!isToday ? (
          <SecondaryButton onClick={onBackToToday} type="button">
            <CalendarDays size={17} />
            Back to today
          </SecondaryButton>
        ) : null}
      </div>
    </section>
  )
}

function CompanionSection({
  activeSection,
  errors,
  form,
  headingRef,
  setForm,
}: {
  activeSection: CompanionSectionId
  errors: FieldErrors
  form: FormState
  headingRef: RefObject<HTMLHeadingElement>
  setForm: (updater: (current: FormState) => FormState) => void
}) {
  if (activeSection === 'body') {
    return (
      <SectionShell
        description="Track cycle events and PCOS-related symptoms as personal observations."
        headingRef={headingRef}
        icon={<Waves size={20} />}
        title="Body signals"
      >
        <ChipGroup
          hint={<InfoTip term="Spotting">{findGeneralTerm('Spotting')?.plain}</InfoTip>}
          label="Cycle event"
          onSelect={(value) => setForm((current) => ({ ...current, cycleEvent: value }))}
          options={['No cycle event', 'Period started', 'Period ended', 'Spotting', 'Cramps', 'Irregular timing']}
          value={form.cycleEvent}
        />
        <Field label="Symptoms note">
          <textarea
            className={`${fieldControlClass} min-h-24`}
            onChange={(event) =>
              setForm((current) => ({ ...current, symptomsNote: event.target.value }))
            }
            placeholder="Optional notes such as acne, fatigue, bloating, cravings, excess hair growth, or weight changes."
            value={form.symptomsNote}
          />
        </Field>
        <ChipGroup
          allowMultiple
          label="Quick symptom tags"
          onSelect={(value) =>
            setForm((current) => ({
              ...current,
              symptomsNote: updateTextList(current.symptomsNote, value),
            }))
          }
          hint={<InfoTip term="Hirsutism">{findGeneralTerm('Hirsutism')?.plain}</InfoTip>}
          options={['Acne', 'Fatigue', 'Bloating', 'Cramps', 'Cravings', 'Excess hair growth (hirsutism)', 'Weight change']}
          value={form.symptomsNote}
        />
        <Field error={errors.weightKg} errorId="daily-weight-error" label="Weight (kg)">
          <input
            aria-describedby={errors.weightKg ? 'daily-weight-error' : undefined}
            aria-invalid={Boolean(errors.weightKg)}
            className={fieldControlClass}
            inputMode="decimal"
            max={500}
            min={20}
            onChange={(event) => setForm((current) => ({ ...current, weightKg: event.target.value }))}
            placeholder="Optional kg value"
            step="0.1"
            type="number"
            value={form.weightKg}
          />
        </Field>
      </SectionShell>
    )
  }

  if (activeSection === 'rhythm') {
    return (
      <SectionShell
        description="Capture daily rhythm context without turning it into recommendations."
        headingRef={headingRef}
        icon={<Moon size={20} />}
        title="Daily rhythm"
      >
        <Field label="Food notes">
          <textarea
            className={`${fieldControlClass} min-h-24`}
            onChange={(event) => setForm((current) => ({ ...current, foodNotes: event.target.value }))}
            placeholder="Meal category, appetite, cravings, or any note you want to remember."
            value={form.foodNotes}
          />
        </Field>
        <ChipGroup
          allowMultiple
          label="Food note tags"
          onSelect={(value) =>
            setForm((current) => ({
              ...current,
              foodNotes: updateTextList(current.foodNotes, value),
            }))
          }
          options={['Regular meals', 'Light appetite', 'Cravings', 'Skipped meal', 'Hydration note']}
          value={form.foodNotes}
        />
        <Field label="Exercise / activity">
          <input
            className={fieldControlClass}
            onChange={(event) => setForm((current) => ({ ...current, exercise: event.target.value }))}
            placeholder="Type, duration, and intensity if you want to track it."
            value={form.exercise}
          />
        </Field>
        <ChipGroup
          label="Activity type"
          onSelect={(value) => setForm((current) => ({ ...current, exercise: value }))}
          options={['Rest day', 'Walk', 'Stretching', 'Workout', 'Active chores']}
          value={form.exercise}
        />
        <Field error={errors.sleepHours} errorId="daily-sleep-error" label="Sleep hours">
          <input
            aria-describedby={errors.sleepHours ? 'daily-sleep-error' : undefined}
            aria-invalid={Boolean(errors.sleepHours)}
            className={fieldControlClass}
            inputMode="decimal"
            max={24}
            min={0}
            onChange={(event) => setForm((current) => ({ ...current, sleepHours: event.target.value }))}
            step="0.5"
            type="number"
            value={form.sleepHours}
          />
        </Field>
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700">Quick sleep entry</p>
          <div className="grid grid-cols-5 gap-2">
            {[5, 6, 7, 8, 9].map((hours) => (
              <button
                className={`min-h-11 rounded-[12px] border text-sm font-semibold transition ${
                  form.sleepHours === String(hours)
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-200'
                }`}
                aria-pressed={form.sleepHours === String(hours)}
                key={hours}
                onClick={() => setForm((current) => ({ ...current, sleepHours: String(hours) }))}
                type="button"
              >
                {hours}h
              </button>
            ))}
          </div>
        </div>
      </SectionShell>
    )
  }

  if (activeSection === 'mind') {
    return (
      <SectionShell
        description="Mood and stress labels are stored for later observational trend summaries."
        headingRef={headingRef}
        icon={<Sparkles size={20} />}
        title="Mood & stress"
      >
        <ChipGroup
          allowMultiple
          description="Pick every mood that fits today. Mixed days are common."
          label="Mood"
          onSelect={(value) => setForm((current) => ({ ...current, mood: updateTextList(current.mood, value) }))}
          options={['Calm', 'Okay', 'Good', 'Low energy', 'Irritable', 'Anxious', 'Sad', 'Motivated']}
          value={form.mood}
        />
        <Field error={errors.mood} errorId="daily-mood-error" label="Mood note">
          <input
            aria-describedby={errors.mood ? 'daily-mood-error' : undefined}
            aria-invalid={Boolean(errors.mood)}
            className={fieldControlClass}
            onChange={(event) => setForm((current) => ({ ...current, mood: event.target.value }))}
            placeholder="Selected moods appear here. You can also type your own, separated by commas."
            value={form.mood}
          />
        </Field>
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700" id="daily-stress-label">Stress level (1 = calm, 10 = very stressed)</p>
          <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
            {Array.from({ length: 10 }, (_, index) => index + 1).map((level) => (
              <button
                className={`min-h-11 rounded-[12px] border text-sm font-semibold transition ${
                  form.stressLevel === String(level)
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-200'
                }`}
                aria-pressed={form.stressLevel === String(level)}
                key={level}
                onClick={() => setForm((current) => ({ ...current, stressLevel: String(level) }))}
                type="button"
              >
                {level}
              </button>
            ))}
          </div>
          {errors.stressLevel ? <p className="mt-1 text-xs font-medium text-rose-700">{errors.stressLevel}</p> : null}
        </div>
      </SectionShell>
    )
  }

  return (
    <SectionShell
      description="Medication entries are user-managed and only stored as adherence context."
      headingRef={headingRef}
      icon={<Pill size={20} />}
      title="Medication note"
    >
      <ChipGroup
        hint={<InfoTip term="Adherence">{findGeneralTerm('Adherence')?.plain}</InfoTip>}
        label="Adherence note"
        onSelect={(value) => setForm((current) => ({ ...current, medicationAdherence: value }))}
        options={['Taken as prescribed', 'Skipped', 'Missed', 'Not applicable', 'Reminder only']}
        value={form.medicationAdherence}
      />
      <Field label="Medication adherence notes">
        <textarea
          className={`${fieldControlClass} min-h-24`}
          onChange={(event) =>
            setForm((current) => ({ ...current, medicationAdherence: event.target.value }))
          }
          placeholder="Optional note only. EndoBridge does not validate medication safety, dosage, or prescriptions."
          value={form.medicationAdherence}
        />
      </Field>
      <div className="rounded-[14px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
        Medication reminders and adherence notes are for personal tracking. EndoBridge does not
        prescribe, validate, adjust, or monitor medication safety.
      </div>
    </SectionShell>
  )
}

function SectionShell({
  children,
  description,
  headingRef,
  icon,
  title,
}: {
  children: ReactNode
  description: string
  headingRef: RefObject<HTMLHeadingElement>
  icon: ReactNode
  title: string
}) {
  return (
    <div>
      <div className="flex items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-[14px] bg-indigo-50 text-indigo-700">
          {icon}
        </div>
        <div>
          <h2 className="text-xl font-semibold text-slate-950 focus:outline-none" ref={headingRef} tabIndex={-1}>
            {title}
          </h2>
          <p className="mt-1 text-sm leading-6 text-slate-600">{description}</p>
        </div>
      </div>
      <div className="mt-6 grid gap-5">{children}</div>
    </div>
  )
}

function ChipGroup({
  allowMultiple = false,
  description,
  hint,
  label,
  onSelect,
  options,
  value,
}: {
  allowMultiple?: boolean
  description?: string
  hint?: ReactNode
  label: string
  onSelect: (value: string) => void
  options: string[]
  value: string
}) {
  return (
    <div>
      <p className="mb-2 text-sm font-medium text-slate-700">
        {label}
        {allowMultiple ? <span className="ml-1 font-normal text-slate-500">(choose any)</span> : null}
        {hint}
      </p>
      {description ? <p className="-mt-1 mb-2 text-xs text-slate-500">{description}</p> : null}
      <div aria-label={label} className="flex flex-wrap gap-2" role="group">
        {options.map((option) => {
          const selected = allowMultiple
            ? value
                .split(', ')
                .map((entry) => entry.trim())
                .includes(option)
            : value === option

          return (
            <button
              aria-pressed={selected}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition ${
                selected
                  ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-200 hover:bg-indigo-50/40'
              }`}
              key={option}
              onClick={() => onSelect(option)}
              type="button"
            >
              {selected ? <Check size={15} /> : null}
              {option}
            </button>
          )
        })}
      </div>
    </div>
  )
}


function logSummary(log: DailyLogRecord) {
  const parts = [
    log.mood,
    log.sleepHours !== null ? `${log.sleepHours} h sleep` : '',
    log.stressLevel !== null ? `stress ${log.stressLevel}/10` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : log.symptomsNote || log.cycleEvent || log.foodNotes || 'Saved check-in'
}

function RecentLogRow({
  isEditing,
  isToday,
  log,
  onDelete,
  onSelect,
}: {
  isEditing: boolean
  isToday: boolean
  log: DailyLogRecord
  onDelete: (logId: string) => void
  onSelect: (log: DailyLogRecord) => void
}) {
  const date = new Date(log.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  return (
    <li className="flex items-center gap-1">
      <button
        aria-current={isEditing ? 'true' : undefined}
        className={`min-w-0 flex-1 rounded-[10px] px-2 py-2.5 text-left transition focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100 ${
          isEditing ? 'bg-indigo-50' : 'hover:bg-slate-50'
        }`}
        onClick={() => onSelect(log)}
        type="button"
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-slate-950">
          {date}
          {isToday ? (
            <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-indigo-800">Today</span>
          ) : null}
          {isEditing ? <span className="text-xs font-medium text-indigo-800">Editing</span> : null}
        </span>
        <span className="mt-0.5 block truncate text-sm text-slate-600">{logSummary(log)}</span>
      </button>
      <button
        aria-label={`Delete the log for ${date}`}
        className="shrink-0 rounded-md p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-rose-100"
        onClick={() => onDelete(log.logId)}
        type="button"
      >
        <Trash2 aria-hidden="true" size={15} />
      </button>
    </li>
  )
}
