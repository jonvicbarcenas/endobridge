import { Save } from 'lucide-react'
import type { FormEvent } from 'react'
import { useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import {
  Field,
  InfoTip,
  Notice,
  Panel,
  PrimaryButton,
  StepNav,
  Stepper,
  fieldControlClass,
  type StepDefinition,
  type StepStatus,
} from '../components/ui'
import { findGeneralTerm } from '../config/glossary'
import { draftSavedAt, formatSavedAt, removeDraft, usePersistentState } from '../hooks/usePersistentState'
import type { QuestionDefinition } from '../config/questionBank'
import { generateQuestionnaire, visibleQuestions } from '../engines/questionnaireGenerator'
import { createLabSession } from '../models/labSession'
import { notifyRecordsChanged } from '../context/records'
import { useAuth } from '../context/auth'
import { useSessionDraft } from '../context/sessionDraft'
import type { QuestionnaireResponse } from '../types/session'

type ResponseDraft = Record<string, string | string[]>

// Plain-language help for questions that use medical words.
const questionGlossaryTerms: Record<string, string> = {
  'q4-cycle-regularity-3-months': 'Cycle irregularity',
  'q7-menstrual-flow': 'Menstrual flow',
  'q10-unwanted-hair': 'Hirsutism',
  'q11-hair-thinning': 'Hair thinning',
  'q12-hair-growth-location': 'Hirsutism',
  'q16-spotting': 'Spotting',
  'q19-fatigue-frequency': 'Fatigue',
  'q9-acne': 'Acne',
  'q29-medication-scheduled': 'Adherence',
}

const questionnairePages = [
  {
    id: 'profile',
    title: 'Profile measurements',
    description: 'Age, weight in kg, and height in cm are labeled strictly for BMI context.',
    questionIds: ['q1-age', 'q2-current-weight', 'q3-height'],
  },
  {
    id: 'cycle',
    title: 'Cycle pattern',
    description: 'Cycle timing, period pattern, and recent pelvic discomfort.',
    questionIds: [
      'q4-cycle-regularity-3-months',
      'q5-usual-cycle-length',
      'q6-last-menstrual-period',
      'q7-menstrual-flow',
      'q8-pelvic-pain',
      'q14-missed-periods',
      'q15-predictable-periods',
      'q16-spotting',
      'q17-cycle-comparison',
    ],
  },
  {
    id: 'skin-hair',
    title: 'Skin and hair symptoms',
    description: 'Acne, unwanted hair growth, hair thinning, and location notes.',
    questionIds: [
      'q9-acne',
      'q10-unwanted-hair',
      'q11-hair-thinning',
      'q12-hair-growth-location',
      'q13-skin-hair-change',
    ],
  },
  {
    id: 'metabolic',
    title: 'Metabolic and body changes',
    description: 'Weight change, fatigue, cravings, activity, and lifestyle context.',
    questionIds: [
      'q18-weight-changes',
      'q19-fatigue-frequency',
      'q20-cravings-hunger',
      'q21-physical-activity',
      'q23-activity-notes',
    ],
  },
  {
    id: 'daily',
    title: 'Daily context',
    description: 'Sleep, stress, mood, and symptom notes that can be joined with daily logs.',
    questionIds: ['q24-sleep-hours', 'q27-mood', 'q28-other-symptoms'],
  },
  {
    id: 'adherence',
    title: 'Medication and adherence context',
    description: 'Reminder-related tracking only; medication details stay out of AI payloads.',
    questionIds: ['q29-medication-scheduled'],
  },
] as const

function isMissingRequired(question: QuestionDefinition, value: string | string[] | undefined) {
  if (!question.required) return false
  if (Array.isArray(value)) return value.length === 0
  return !value?.trim()
}

function questionsByPage(questions: QuestionDefinition[]) {
  return questionnairePages
    .map((page) => ({
      ...page,
      questions: page.questionIds
        .map((id) => questions.find((question) => question.id === id))
        .filter((question): question is QuestionDefinition => Boolean(question)),
    }))
    .filter((page) => page.questions.length > 0)
}

export function QuestionnairePage() {
  const navigate = useNavigate()
  const { api, token, user } = useAuth()
  const { draft, clearDraft } = useSessionDraft()
  const prefilledResponses = useMemo<ResponseDraft>(() => {
    if (!draft) return {} as ResponseDraft
    return {
      'q1-age': draft.input.age ? String(draft.input.age) : '',
      'q2-current-weight': draft.input.weightKg ? String(draft.input.weightKg) : '',
      'q3-height': draft.input.heightCm ? String(draft.input.heightCm) : '',
    }
  }, [draft])
  const draftKey = user && draft ? `questionnaire.${user.userId}` : null
  // Answers and the current step survive a refresh or leaving the page (cleared on save or logout).
  const [storedResponses, setResponses, clearResponses] = usePersistentState<ResponseDraft>(draftKey, {})
  const [progress, setProgress, clearProgress] = usePersistentState<{ step: number; furthest: number }>(
    draftKey ? `${draftKey}.step` : null,
    { step: 0, furthest: 0 },
  )
  const [resumedAt] = useState(() => (draftKey && hasAnswers(storedResponsesSnapshot(draftKey)) ? draftSavedAt(draftKey) : null))
  // Measurements from the lab step always win over anything stored earlier.
  const responses = useMemo<ResponseDraft>(
    () => ({ ...storedResponses, ...prefilledResponses }),
    [prefilledResponses, storedResponses],
  )
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [attemptedPages, setAttemptedPages] = useState<Set<string>>(() => new Set())
  const [completedSessionId, setCompletedSessionId] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const generatedQuestions = useMemo(() => {
    if (!draft) return []

    const flags = Object.values(draft.validation.validatedBiomarkers)
        .filter((entry) => entry?.isFlagged)
        .map((entry) => ({
          key: entry.key,
          direction: entry.direction,
        }))

    return generateQuestionnaire({
      biomarkers: draft.validation.validatedBiomarkers,
      flags,
      includeDailyContext: true,
      hasMedicationRecords: true,
    })
  }, [draft])

  const questions = visibleQuestions(generatedQuestions, responses)
  const questionsToAnswer = questions.filter((question) => !prefilledResponses[question.id])
  const pageGroups = useMemo(() => questionsByPage(questionsToAnswer), [questionsToAnswer])
  const steps: StepDefinition[] = [...pageGroups.map((page) => ({ id: page.id, title: page.title })), { id: 'review', title: 'Review' }]
  const reviewIndex = pageGroups.length
  const currentStep = Math.min(progress.step, reviewIndex)
  const activePage = currentStep < reviewIndex ? pageGroups[currentStep] : null

  if (!draft) {
    if (completedSessionId) {
      return <Navigate replace to={`/history/${completedSessionId}`} />
    }

    return <Navigate replace to="/lab" />
  }

  const activeDraft = draft
  const missingOn = (pageIndex: number) =>
    pageGroups[pageIndex]?.questions.filter((question) => isMissingRequired(question, responses[question.id])) ?? []
  const allMissing = pageGroups.flatMap((_, index) => missingOn(index))

  function goTo(step: number) {
    setError('')
    setProgress((current) => ({ step, furthest: Math.max(current.furthest, step) }))
    window.requestAnimationFrame(() => {
      headingRef.current?.focus()
      headingRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    })
  }

  function next() {
    if (!activePage) return
    const missing = missingOn(currentStep)
    if (missing.length > 0) {
      setAttemptedPages((current) => new Set(current).add(activePage.id))
      setError(
        missing.length === 1
          ? `Answer ${missing[0].code} to continue.`
          : `Answer the ${missing.length} required questions on this page to continue: ${missing.map((question) => question.code).join(', ')}.`,
      )
      window.requestAnimationFrame(() => document.getElementById(`question-${missing[0].id}`)?.focus())
      return
    }
    goTo(currentStep + 1)
  }

  function normalizedResponses(): QuestionnaireResponse {
    return Object.fromEntries(
      questions.map((question) => {
        const value = responses[question.id]

        if (Array.isArray(value)) {
          return [question.id, value.length > 0 ? value : null]
        }

        if (question.type === 'number') {
          return [question.id, value ? Number(value) : null]
        }

        return [question.id, value?.trim() || null]
      }),
    )
  }

  async function saveSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (currentStep < reviewIndex) {
      next()
      return
    }
    if (allMissing.length > 0) {
      const firstPage = pageGroups.findIndex((_, index) => missingOn(index).length > 0)
      setAttemptedPages(new Set(pageGroups.map((page) => page.id)))
      setError(`Some required questions are unanswered: ${allMissing.map((question) => question.code).join(', ')}. Go back to answer them.`)
      if (firstPage !== -1) goTo(firstPage)
      return
    }

    const session = createLabSession(activeDraft.input, activeDraft.validation, normalizedResponses())
    if (token) {
      setIsSaving(true)
      setError('')
      try {
        await api.createRecord(token, 'lab-sessions', session)
      } catch {
        setError('The session could not be saved. Your answers are kept; check your connection and try again.')
        setIsSaving(false)
        return
      }
      setIsSaving(false)
    }
    setCompletedSessionId(session.sessionId)
    clearResponses()
    clearProgress()
    if (user) removeDraft(`lab.${user.userId}`)
    clearDraft()
    notifyRecordsChanged()
    navigate(`/history/${session.sessionId}`)
  }

  function statusFor(index: number): StepStatus {
    if (index === currentStep) return 'current'
    if (index < reviewIndex && attemptedPages.has(pageGroups[index].id) && missingOn(index).length > 0) return 'error'
    if (index <= progress.furthest) return index < reviewIndex && missingOn(index).length > 0 ? 'upcoming' : 'complete'
    return 'upcoming'
  }

  return (
    <form className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.8fr)]" noValidate onSubmit={saveSession}>
      <Panel
        description="Questions come from a fixed list. Your lab values only decide which ones appear; AI does not write questions."
        title="Cycle and symptom questions"
      >
        {resumedAt ? (
          <Notice className="mb-4" tone="info">
            Picking up where you left off (saved {formatSavedAt(resumedAt)}).
          </Notice>
        ) : null}

        <Stepper
          currentIndex={currentStep}
          label="Questionnaire sections"
          onSelect={(index) => {
            if (index <= progress.furthest) goTo(index)
          }}
          statusFor={statusFor}
          steps={steps}
        />

        <div className="mt-6">
          {activePage ? (
            <section aria-labelledby="questionnaire-step-heading" className="space-y-4" key={activePage.id}>
              <div>
                <h2 className="text-base font-semibold text-slate-950 focus:outline-none" id="questionnaire-step-heading" ref={headingRef} tabIndex={-1}>
                  {activePage.title}
                </h2>
                <p className="text-sm leading-6 text-slate-600">
                  {activePage.description} {activePage.questions.length}{' '}
                  {activePage.questions.length === 1 ? 'question' : 'questions'}.
                </p>
              </div>
              {activePage.questions.map((question) => (
                <QuestionField
                  key={question.id}
                  onChange={(value) => {
                    setError('')
                    setResponses((current) => ({
                      ...current,
                      [question.id]: value,
                    }))
                  }}
                  question={question}
                  value={responses[question.id]}
                  error={
                    attemptedPages.has(activePage.id) && isMissingRequired(question, responses[question.id])
                      ? 'Answer this question to continue.'
                      : undefined
                  }
                />
              ))}
            </section>
          ) : (
            <section aria-labelledby="questionnaire-step-heading">
              <h2 className="text-base font-semibold text-slate-950 focus:outline-none" id="questionnaire-step-heading" ref={headingRef} tabIndex={-1}>
                Review your answers
              </h2>
              <p className="text-sm leading-6 text-slate-600">
                Check everything before saving. Saving creates the lab session in your history.
              </p>
              <div className="mt-4 space-y-4">
                {pageGroups.map((page, pageIndex) => (
                  <section className="rounded-[12px] border border-slate-200" key={page.id}>
                    <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5">
                      <h3 className="text-sm font-semibold text-slate-950">{page.title}</h3>
                      <button
                        className="text-sm font-semibold text-indigo-700 hover:underline focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
                        onClick={() => goTo(pageIndex)}
                        type="button"
                      >
                        Edit<span className="sr-only"> {page.title}</span>
                      </button>
                    </div>
                    <dl className="divide-y divide-slate-100">
                      {page.questions.map((question) => {
                        const answer = formatAnswer(responses[question.id])
                        const missing = isMissingRequired(question, responses[question.id])
                        return (
                          <div className="grid gap-1 px-4 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:gap-4" key={question.id}>
                            <dt className="text-slate-600">{question.label}</dt>
                            <dd className={missing ? 'font-medium text-rose-700' : answer ? 'text-slate-950' : 'text-slate-500'}>
                              {missing ? 'Required, not answered' : answer || 'Skipped'}
                            </dd>
                          </div>
                        )
                      })}
                    </dl>
                  </section>
                ))}
              </div>
            </section>
          )}
        </div>

        <div aria-live="polite">{error ? <Notice className="mt-4" tone="error">{error}</Notice> : null}</div>

        <StepNav
          final={
            activePage ? undefined : (
              <PrimaryButton disabled={isSaving} type="submit">
                <Save size={18} />
                {isSaving ? 'Saving…' : 'Save session'}
              </PrimaryButton>
            )
          }
          nextLabel={currentStep === reviewIndex - 1 ? 'Review answers' : 'Next section'}
          onBack={currentStep > 0 ? () => goTo(currentStep - 1) : () => navigate('/lab')}
          onNext={activePage ? next : undefined}
        />
      </Panel>

      <Panel title="Session context">
        <dl className="space-y-3 text-sm">
          <div>
            <dt className="font-medium text-slate-900">Age</dt>
            <dd className="text-slate-600">{activeDraft.input.age}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Weight</dt>
            <dd className="text-slate-600">
              {activeDraft.input.weightKg ? `${activeDraft.input.weightKg} kg` : 'Not provided'}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Height</dt>
            <dd className="text-slate-600">
              {activeDraft.input.heightCm ? `${activeDraft.input.heightCm} cm` : 'Not provided'}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Cycle regularity</dt>
            <dd className="text-slate-600">
              {typeof responses['q4-cycle-regularity-3-months'] === 'string'
                ? responses['q4-cycle-regularity-3-months']
                : 'Not answered yet'}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Outside general ranges</dt>
            <dd className="text-slate-600">
              {activeDraft.validation.flags.length > 0
                ? activeDraft.validation.flags.join(', ')
                : 'None'}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Questions</dt>
            <dd className="text-slate-600">
              {questionsToAnswer.length} across {pageGroups.length} sections, {questionsToAnswer.filter((question) => question.required).length} required.
            </dd>
          </div>
        </dl>
      </Panel>
    </form>
  )
}

function formatAnswer(value: string | string[] | undefined) {
  if (Array.isArray(value)) return value.join(', ')
  return value?.trim() ?? ''
}

function hasAnswers(value: ResponseDraft | null) {
  return Boolean(value && Object.values(value).some((answer) => (Array.isArray(answer) ? answer.length > 0 : Boolean(answer?.trim()))))
}

function storedResponsesSnapshot(key: string): ResponseDraft | null {
  try {
    const raw = window.localStorage.getItem(`endobridge.draft.${key}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { v?: number; value?: ResponseDraft }
    return parsed?.v === 1 ? parsed.value ?? null : (parsed as ResponseDraft)
  } catch {
    return null
  }
}

function QuestionField({
  onChange,
  question,
  value,
  error,
}: {
  onChange: (value: string | string[]) => void
  question: QuestionDefinition
  value: string | string[] | undefined
  error?: string
}) {
  const fieldLabel = `${question.code}. ${question.label}${question.required ? '' : ' (optional)'}`
  const glossaryTerm = questionGlossaryTerms[question.id]
  const glossaryEntry = glossaryTerm ? findGeneralTerm(glossaryTerm) : undefined

  return (
    <Field
      error={error}
      hint={glossaryEntry ? <InfoTip term={glossaryEntry.term}>{glossaryEntry.plain}</InfoTip> : undefined}
      label={fieldLabel}
    >
      {question.type === 'select' ? (
        <select
          aria-label={question.label}
          className={fieldControlClass}
          id={`question-${question.id}`}
          onChange={(event) => onChange(event.target.value)}
          value={typeof value === 'string' ? value : ''}
        >
          <option value="">Select an answer</option>
          {question.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : question.type === 'multiselect' ? (
        <div className="grid gap-2 rounded-[12px] border border-slate-200 bg-white p-3 sm:grid-cols-2">
          {question.options?.map((option) => {
            const values = Array.isArray(value) ? value : []
            return (
              <label className="flex items-center gap-2 text-sm text-slate-700" key={option}>
                <input
                  checked={values.includes(option)}
                  className="size-4 rounded border-slate-300 text-indigo-700 focus:ring-indigo-200"
                  onChange={(event) => {
                    onChange(
                      event.target.checked
                        ? [...values, option]
                        : values.filter((entry) => entry !== option),
                    )
                  }}
                  type="checkbox"
                />
                {option}
              </label>
            )
          })}
        </div>
      ) : question.type === 'number' || question.type === 'date' ? (
        <input
          aria-label={question.label}
          className={fieldControlClass}
          id={`question-${question.id}`}
          onChange={(event) => onChange(event.target.value)}
          type={question.type}
          value={typeof value === 'string' ? value : ''}
        />
      ) : (
        <textarea
          aria-label={question.label}
          id={`question-${question.id}`}
          className={`${fieldControlClass} min-h-24`}
          onChange={(event) => onChange(event.target.value)}
          value={typeof value === 'string' ? value : ''}
        />
      )}
      {question.purpose ? <p className="mt-1 text-xs text-slate-500">{question.purpose}</p> : null}
    </Field>
  )
}
