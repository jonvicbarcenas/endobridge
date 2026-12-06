import { Bell, CalendarDays, Check, Edit3, Pill, Save, Trash2 } from 'lucide-react'
import type { FormEvent } from 'react'
import { useCallback, useEffect, useState } from 'react'
import {
  calculateNextReminderAt,
  dosageUnitsByForm,
  formatDosage,
  isMedicationDue,
  medicationForms,
  medicationFrequencyOptions,
  reminderDaysThisWeek,
} from '../config/medications'
import { notifyRecordsChanged } from '../context/records'
import { useAuth } from '../context/auth'
import { ReminderChannelsPanel } from '../components/ReminderChannelsPanel'
import type { MedicationFrequency, MedicationRecord } from '../types/session'
import {
  EmptyState,
  Field,
  Notice,
  Panel,
  PrimaryButton,
  SecondaryButton,
  StatCard,
  StatusBadge,
  fieldControlClass,
} from '../components/ui'

function createId() {
  if (globalThis.crypto?.randomUUID) {
    return `med-${globalThis.crypto.randomUUID()}`
  }

  return `med-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function formatReminder(timestamp: string | null) {
  if (!timestamp) return 'As needed'
  return new Date(timestamp).toLocaleString()
}

type MedicationForm = (typeof medicationForms)[number]

const emptyForm = {
  name: '',
  dosageAmount: '',
  dosageForm: 'Tablet' as MedicationForm,
  dosageUnit: dosageUnitsByForm.Tablet[0],
  scheduleTime: '08:00',
  frequency: 'daily' as MedicationFrequency,
}

/** Split a saved dosage like "500 mg" back into amount and unit for editing. */
function parseDosage(dosage: string, form: MedicationForm) {
  const units = dosageUnitsByForm[form]
  const unit = [...units].sort((a, b) => b.length - a.length).find((entry) => dosage.endsWith(` ${entry}`))
  return unit
    ? { dosageAmount: dosage.slice(0, -unit.length - 1), dosageUnit: unit }
    : { dosageAmount: dosage, dosageUnit: units[0] }
}

function isMedicationForm(value: string | undefined): value is MedicationForm {
  return Boolean(value && (medicationForms as readonly string[]).includes(value))
}

type Feedback = { tone: 'success' | 'error' | 'info'; text: string } | null

function frequencyLabel(medication: MedicationRecord) {
  if (medication.frequency === 'asNeeded') return 'As needed'
  return `${medication.frequency === 'daily' ? 'Daily' : 'Weekly'} at ${medication.scheduleTime}`
}

export function MedicationsPage() {
  const { api, token } = useAuth()
  const [medications, setMedications] = useState<MedicationRecord[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [form, setForm] = useState(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; dosageAmount?: string; scheduleTime?: string }>({})
  const [pendingId, setPendingId] = useState<string | null>(null)

  const activeCount = medications.filter((medication) => medication.isActive).length
  const nextReminder = medications
    .filter((medication) => medication.isActive && medication.nextReminderAt)
    .map((medication) => medication.nextReminderAt as string)
    .sort()[0]

  const load = useCallback(() => {
    if (!token) return
    api
      .listRecordData<MedicationRecord>(token, 'medications')
      .then((records) => {
        setMedications(records)
        setLoadState('ready')
      })
      .catch(() => setLoadState('error'))
  }, [api, token])

  useEffect(() => {
    load()
  }, [load])

  function updateForm(patch: Partial<typeof emptyForm>) {
    setFeedback(null)
    setFieldErrors((current) => {
      const next = { ...current }
      Object.keys(patch).forEach((key) => delete next[key as keyof typeof next])
      return next
    })
    setForm((current) => ({ ...current, ...patch }))
  }

  function resetForm() {
    setForm(emptyForm)
    setEditingId(null)
    setFieldErrors({})
  }

  async function saveReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token) return
    const name = form.name.trim()
    const amount = form.dosageAmount.trim()

    const errors: typeof fieldErrors = {}
    if (!name) errors.name = 'Enter the medication name.'
    if (!amount) errors.dosageAmount = 'Enter the dose, for example 500.'
    if (!form.scheduleTime) errors.scheduleTime = 'Choose a time.'
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      setFeedback(null)
      const firstField = (['name', 'dosageAmount', 'scheduleTime'] as const).find((key) => errors[key])
      document.getElementById(`medication-${firstField}`)?.focus()
      return
    }
    const dosage = `${amount} ${form.dosageUnit}`

    const existing = editingId
      ? medications.find((medication) => medication.medId === editingId)
      : null
    const medication: MedicationRecord = {
      medId: existing?.medId ?? createId(),
      name,
      dosage,
      dosageForm: form.dosageForm,
      scheduleTime: form.scheduleTime,
      frequency: form.frequency,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      nextReminderAt: calculateNextReminderAt({
        scheduleTime: form.scheduleTime,
        frequency: form.frequency,
      }),
      isActive: existing?.isActive ?? true,
      lastTakenAt: existing?.lastTakenAt ?? null,
    }

    try {
      await api.createRecord<MedicationRecord>(token, 'medications', medication)
    } catch {
      setFeedback({ tone: 'error', text: 'The reminder could not be saved. Check your connection and try again.' })
      return
    }
    setMedications((current) => [
      medication,
      ...current.filter((entry) => entry.medId !== medication.medId),
    ])
    resetForm()
    setFeedback({ tone: 'success', text: existing ? 'Reminder updated.' : 'Medication reminder saved to your account.' })
    notifyRecordsChanged()
  }

  function editReminder(medication: MedicationRecord) {
    setEditingId(medication.medId)
    const dosageForm = isMedicationForm(medication.dosageForm) ? medication.dosageForm : 'Other'
    setForm({
      name: medication.name,
      dosageForm,
      ...parseDosage(medication.dosage, dosageForm),
      scheduleTime: medication.scheduleTime,
      frequency: medication.frequency,
    })
    setFieldErrors({})
    setFeedback(null)
    document.getElementById('medication-name')?.focus()
  }

  /** Saves a change to one reminder; reports failure instead of throwing. */
  async function updateMedication(medication: MedicationRecord, updated: MedicationRecord, success: string) {
    if (!token) return
    setPendingId(medication.medId)
    try {
      await api.updateRecord<MedicationRecord>(token, 'medications', medication.medId, updated)
      setMedications((current) =>
        current.map((entry) => (entry.medId === medication.medId ? updated : entry)),
      )
      setFeedback({ tone: 'success', text: success })
      notifyRecordsChanged()
    } catch {
      setFeedback({ tone: 'error', text: `${medication.name} could not be updated. Check your connection and try again.` })
    } finally {
      setPendingId(null)
    }
  }

  function toggleReminder(medication: MedicationRecord) {
    const isActive = !medication.isActive
    void updateMedication(
      medication,
      {
        ...medication,
        isActive,
        nextReminderAt: isActive
          ? calculateNextReminderAt({ scheduleTime: medication.scheduleTime, frequency: medication.frequency })
          : null,
      },
      isActive ? `${medication.name} reminders resumed.` : `${medication.name} reminders paused.`,
    )
  }

  function markTaken(medication: MedicationRecord) {
    void updateMedication(
      medication,
      {
        ...medication,
        lastTakenAt: new Date().toISOString(),
        nextReminderAt: calculateNextReminderAt({
          scheduleTime: medication.scheduleTime,
          frequency: medication.frequency,
        }),
      },
      `${medication.name} marked as taken.`,
    )
  }

  async function deleteReminder(medication: MedicationRecord) {
    if (!token) return
    const confirmed = window.confirm(
      `Delete ${medication.name}? This removes the reminder from your account.`,
    )

    if (!confirmed) return

    setPendingId(medication.medId)
    try {
      await api.deleteRecord(token, 'medications', medication.medId)
      setMedications((current) => current.filter((entry) => entry.medId !== medication.medId))
      if (editingId === medication.medId) resetForm()
      setFeedback({ tone: 'success', text: 'Medication reminder deleted.' })
      notifyRecordsChanged()
    } catch {
      setFeedback({ tone: 'error', text: `${medication.name} could not be deleted. Check your connection and try again.` })
    } finally {
      setPendingId(null)
    }
  }

  return (
    <section className="space-y-6">
      <Notice tone="warning">
        <p className="font-semibold">You manage these entries.</p>
        <p>
          EndoBridge does not check, prescribe, recommend, or adjust medication. Reminders are
          best-effort: they depend on your device, browser permissions, and connection.
        </p>
      </Notice>

      <div className="grid gap-3 md:grid-cols-3">
        <StatCard
          detail="Saved to your account"
          icon={<Pill size={18} />}
          label="Reminders"
          value={medications.length.toString()}
        />
        <StatCard
          detail={`${medications.length - activeCount} paused`}
          icon={<Bell size={18} />}
          label="Active"
          tone="emerald"
          value={activeCount.toString()}
        />
        <StatCard
          detail={nextReminder ? new Date(nextReminder).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }) : 'No scheduled reminders'}
          icon={<CalendarDays size={18} />}
          label="Next reminder"
          tone="amber"
          value={nextReminder ? new Date(nextReminder).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '—'}
        />
      </div>

      <Panel
        description="Add reminders only for medications your clinician has already prescribed."
        title={editingId ? 'Edit reminder' : 'Add a reminder'}
      >
        <form className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6" noValidate onSubmit={saveReminder}>
          <Field error={fieldErrors.name} errorId="medication-name-error" label="Medication name" required wrapperClassName="lg:col-span-3">
            <input
              aria-describedby={fieldErrors.name ? 'medication-name-error' : undefined}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-label="Medication name"
              autoComplete="off"
              className={fieldControlClass}
              id="medication-name"
              onChange={(event) => updateForm({ name: event.target.value })}
              value={form.name}
            />
          </Field>
          <Field label="Form" wrapperClassName="lg:col-span-3">
            <select
              aria-label="Medication form"
              className={fieldControlClass}
              onChange={(event) => {
                const dosageForm = event.target.value as MedicationForm
                updateForm({ dosageForm, dosageUnit: dosageUnitsByForm[dosageForm][0] })
              }}
              value={form.dosageForm}
            >
              {medicationForms.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </Field>
          <div className="block text-sm font-medium text-slate-700 lg:col-span-2">
            <span className="mb-1 block">
              Dose
              <span aria-hidden="true" className="ml-1 text-rose-700">
                *
              </span>
              <span className="sr-only"> required</span>
            </span>
            <div className="flex gap-2">
              <input
                aria-describedby={fieldErrors.dosageAmount ? 'medication-dosageAmount-error' : undefined}
                aria-invalid={Boolean(fieldErrors.dosageAmount)}
                aria-label="Dosage"
                className={`${fieldControlClass} min-w-0`}
                id="medication-dosageAmount"
                inputMode="decimal"
                onChange={(event) => updateForm({ dosageAmount: event.target.value })}
                placeholder="e.g. 500"
                value={form.dosageAmount}
              />
              <select
                aria-label="Dose unit"
                className={`${fieldControlClass} w-auto min-w-[6.5rem]`}
                onChange={(event) => updateForm({ dosageUnit: event.target.value })}
                value={form.dosageUnit}
              >
                {dosageUnitsByForm[form.dosageForm].map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </div>
            {fieldErrors.dosageAmount ? (
              <span className="mt-1 block text-xs font-medium text-rose-700" id="medication-dosageAmount-error">
                {fieldErrors.dosageAmount}
              </span>
            ) : null}
          </div>
          <Field error={fieldErrors.scheduleTime} errorId="medication-scheduleTime-error" label="Time" required wrapperClassName="lg:col-span-2">
            <input
              aria-describedby={fieldErrors.scheduleTime ? 'medication-scheduleTime-error' : undefined}
              aria-invalid={Boolean(fieldErrors.scheduleTime)}
              aria-label="Schedule time"
              className={fieldControlClass}
              id="medication-scheduleTime"
              onChange={(event) => updateForm({ scheduleTime: event.target.value })}
              type="time"
              value={form.scheduleTime}
            />
          </Field>
          <Field label="How often" wrapperClassName="lg:col-span-2">
            <select
              aria-label="Frequency"
              className={fieldControlClass}
              onChange={(event) => updateForm({ frequency: event.target.value as MedicationFrequency })}
              value={form.frequency}
            >
              {medicationFrequencyOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-6">
            <PrimaryButton type="submit">
              <Save size={18} />
              {editingId ? 'Save changes' : 'Save reminder'}
            </PrimaryButton>
            {editingId ? <SecondaryButton onClick={resetForm}>Cancel edit</SecondaryButton> : null}
          </div>
        </form>

        <div aria-live="polite">
          {feedback ? <Notice className="mt-4" tone={feedback.tone}>{feedback.text}</Notice> : null}
        </div>
      </Panel>

      <Panel title="Your reminders">
        {loadState === 'error' ? (
          <Notice tone="error">
            <p>Your reminders could not be loaded. Check your connection.</p>
            <button
              className="mt-1 font-semibold underline"
              onClick={() => {
                setLoadState('loading')
                load()
              }}
              type="button"
            >
              Try again
            </button>
          </Notice>
        ) : loadState === 'loading' && medications.length === 0 ? (
          <p className="text-sm text-slate-500">Loading reminders…</p>
        ) : medications.length === 0 ? (
          <EmptyState title="No medication reminders yet">
            Add one above. It will show here with its schedule and next reminder time.
          </EmptyState>
        ) : (
          <div className="grid gap-3">
            {medications.map((medication) => (
              <MedicationCard
                busy={pendingId === medication.medId}
                key={medication.medId}
                medication={medication}
                onDelete={deleteReminder}
                onEdit={editReminder}
                onMarkTaken={markTaken}
                onToggle={toggleReminder}
              />
            ))}
          </div>
        )}
      </Panel>

      <ReminderChannelsPanel />

      <ReminderCalendar medications={medications} />
    </section>
  )
}

function ReminderCalendar({ medications }: { medications: MedicationRecord[] }) {
  const today = new Date()
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today)
    day.setDate(day.getDate() + index)
    return day
  })
  const scheduled = medications
    .filter((medication) => medication.isActive)
    .map((medication) => ({ medication, days: reminderDaysThisWeek(medication, today) }))

  return (
    <Panel title="Your next 7 days">
      {scheduled.length === 0 ? (
        <EmptyState title="Nothing scheduled">Active reminders will appear on this calendar.</EmptyState>
      ) : (
        <div className="-mx-1 overflow-x-auto px-1">
          <div className="grid min-w-[560px] grid-cols-7 gap-2">
            {days.map((day, index) => {
              const items = scheduled.filter((entry) => entry.days[index])
              const isToday = index === 0
              return (
                <div
                  className={`min-h-28 rounded-[12px] border p-2 ${isToday ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 bg-slate-50'}`}
                  key={day.toISOString()}
                >
                  <p className={`text-xs font-semibold uppercase ${isToday ? 'text-indigo-700' : 'text-slate-500'}`}>
                    {isToday ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'short' })}
                  </p>
                  <p className="text-lg font-semibold text-slate-950">{day.getDate()}</p>
                  <ul className="mt-1 space-y-1">
                    {items
                      .sort((a, b) => a.medication.scheduleTime.localeCompare(b.medication.scheduleTime))
                      .map(({ medication }) => (
                        <li
                          className="rounded-md bg-white px-1.5 py-1 text-[11px] leading-4 text-slate-700 shadow-sm"
                          key={medication.medId}
                        >
                          <span className="font-semibold">{medication.scheduleTime}</span> {medication.name}
                        </li>
                      ))}
                  </ul>
                </div>
              )
            })}
          </div>
        </div>
      )}
      <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
        <CalendarDays size={14} />
        "As needed" reminders are not shown because they have no fixed time.
      </p>
    </Panel>
  )
}

function MedicationCard({
  busy,
  medication,
  onDelete,
  onEdit,
  onMarkTaken,
  onToggle,
}: {
  busy: boolean
  medication: MedicationRecord
  onDelete: (medication: MedicationRecord) => void
  onEdit: (medication: MedicationRecord) => void
  onMarkTaken: (medication: MedicationRecord) => void
  onToggle: (medication: MedicationRecord) => void
}) {
  const due = isMedicationDue(medication)

  return (
    <article className="rounded-[14px] border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-slate-950">{medication.name}</h3>
            <StatusBadge tone={medication.isActive ? 'success' : 'neutral'}>
              {medication.isActive ? 'Active' : 'Paused'}
            </StatusBadge>
            {due ? <StatusBadge tone="warning">Due now</StatusBadge> : null}
          </div>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="font-medium text-slate-900">Dosage</dt>
              <dd className="text-slate-600">{formatDosage(medication)}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-900">Schedule</dt>
              <dd className="text-slate-600">{frequencyLabel(medication)}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-900">Next reminder</dt>
              <dd className="text-slate-600">{medication.isActive ? formatReminder(medication.nextReminderAt) : 'Paused'}</dd>
            </div>
          </dl>
        </div>
        <div aria-busy={busy} className="flex flex-wrap gap-2">
          <SecondaryButton disabled={busy || !medication.isActive} onClick={() => onMarkTaken(medication)}>
            <Check size={17} />
            Mark taken
          </SecondaryButton>
          <SecondaryButton
            aria-label={`${medication.isActive ? 'Pause' : 'Resume'} ${medication.name}`}
            disabled={busy}
            onClick={() => onToggle(medication)}
          >
            {medication.isActive ? 'Pause' : 'Resume'}
          </SecondaryButton>
          <SecondaryButton
            aria-label={`Edit ${medication.name}`}
            onClick={() => onEdit(medication)}
          >
            <Edit3 size={17} />
            Edit
          </SecondaryButton>
          <SecondaryButton
            aria-label={`Delete ${medication.name}`}
            disabled={busy}
            onClick={() => onDelete(medication)}
          >
            <Trash2 size={17} />
            Delete
          </SecondaryButton>
        </div>
      </div>
    </article>
  )
}
