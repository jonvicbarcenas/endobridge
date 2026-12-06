import { AlertTriangle, CheckCircle2, ClipboardList, FileText, Info, Loader2, Pencil, RotateCcw, Upload, X } from 'lucide-react'
import type { ChangeEvent, FormEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Field,
  InfoTip,
  Notice,
  Panel,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
  StepNav,
  Stepper,
  fieldControlClass,
  type StepStatus,
} from '../components/ui'
import { biomarkerGlossary, findGeneralTerm, unitGlossary } from '../config/glossary'
import { draftSavedAt, formatSavedAt, usePersistentState } from '../hooks/usePersistentState'
import { BackendApiError } from '../services/backendApiService'
import { formatBytes, prepareLabUpload } from '../services/imageCompression'
import { allBiomarkers, assayDependentBiomarkers, referenceRanges, requiredNewBiomarkers } from '../config/referenceRanges'
import { calculateBmi } from '../engines/measurementEngine'
import { validateLabSessionInput } from '../engines/validationEngine'
import { notifyRecordsChanged } from '../context/records'
import { useAuth } from '../context/auth'
import { useSessionDraft } from '../context/sessionDraft'
import { biomarkerGroups, friendlyValidationMessage, labSteps, stepForValidationMessage, type LabStepId } from './labEntrySteps'
import type { ExtractedBiomarkerValue, LabDocumentRecord } from '../types/monitoring'
import type { BiomarkerInputMap, BiomarkerKey, LabSessionInput } from '../types/session'

type ActiveBiomarkerKey = (typeof allBiomarkers)[number]

const initialBiomarkers: Record<ActiveBiomarkerKey, string> = {
  totalTestosterone: '',
  triglycerides: '',
  fastingGlucose: '',
  totalCholesterol: '',
  hdlC: '',
  ldlC: '',
  tsh: '',
  freeT3: '',
  freeT4: '',
  hba1c: '',
}

function buildInput({
  age,
  heightCm,
  labDocumentIds,
  weightKg,
  biomarkerValues,
}: {
  age: string
  heightCm: string
  labDocumentIds: string[]
  weightKg: string
  biomarkerValues: Record<ActiveBiomarkerKey, string>
}): LabSessionInput {
  const calculatedBmi = calculateBmi({
    weightKg: Number(weightKg),
    heightCm: Number(heightCm),
  })
  const biomarkers = Object.fromEntries(
    allBiomarkers
      .filter((key) => biomarkerValues[key].trim())
      .map((key) => [
        key,
        {
          value: Number(biomarkerValues[key]),
          unit: referenceRanges[key].unit,
        },
      ]),
  ) as BiomarkerInputMap

  return {
    age: Number(age),
    bmi: calculatedBmi ?? undefined,
    weightKg: weightKg.trim() ? Number(weightKg) : undefined,
    heightCm: heightCm.trim() ? Number(heightCm) : undefined,
    labDocumentIds,
    panelVersion: 'fixed-ten',
    biomarkers,
  }
}

function rangeLabel(direction?: string) {
  if (direction === 'low') return 'below expected range'
  if (direction === 'high') return 'above expected range'
  if (direction === 'normal') return 'within expected range'
  return 'review value'
}

function validationErrorTargetId(message: string) {
  if (message.startsWith('age')) return 'age'
  if (message.startsWith('weightKg') || message.startsWith('bmi')) return 'weight-kg'
  if (message.startsWith('heightCm')) return 'height-cm'

  const biomarkerKey = allBiomarkers.find((key) => message.startsWith(key))
  return biomarkerKey ? `biomarker-${biomarkerKey}` : undefined
}

function createDocumentId() {
  return globalThis.crypto?.randomUUID
    ? `doc-${globalThis.crypto.randomUUID()}`
    : `doc-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

type UploadPhase = 'idle' | 'preparing' | 'uploading' | 'scanning' | 'saving' | 'done' | 'warning' | 'error'

interface UploadState {
  phase: UploadPhase
  fileName?: string
  progress?: number
  message: string
}

const supportedUploadTypes = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]
const MAX_UPLOAD_BYTES = 6_000_000

function friendlyUploadError(error: unknown) {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return 'Upload cancelled. Choose the file again when you are ready.'
  }
  if (error instanceof BackendApiError) {
    if (error.status === 0) return 'Connection problem: the file could not reach EndoBridge. Check your internet connection, then tap Retry.'
    if (error.status === 408) return 'The upload took too long. Try again on a stronger connection, or use a smaller photo.'
    if (error.status === 413) return 'This file is too large to scan. Use a PDF or photo under 6 MB.'
    if (error.status === 429) return 'You scanned several files in a short time. Wait about a minute, then tap Retry.'
    if (error.status === 401) return 'Your login session expired. Log in again, then upload the file.'
    if (error.status === 400) return 'This file could not be read as a lab report. Use a clear PDF, photo (JPG, PNG, WEBP), DOCX, or text file.'
    if (error.status === 403) return 'Accept the terms and privacy notice before uploading files.'
  }
  return 'Something went wrong while scanning the file. Tap Retry, or type the values into the form.'
}

const uploadPhaseLabel: Record<UploadPhase, string> = {
  idle: '',
  preparing: 'Preparing file',
  uploading: 'Uploading',
  scanning: 'Reading lab values',
  saving: 'Saving to your account',
  done: 'Scan complete',
  warning: 'Scan finished with a warning',
  error: 'Upload failed',
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}


function hasLabDraftContent(draft: { age: string; weightKg: string; heightCm: string; biomarkerValues: Record<string, string> }) {
  return Boolean(
    draft.age.trim() || draft.weightKg.trim() || draft.heightCm.trim() ||
      Object.values(draft.biomarkerValues).some((value) => value.trim()),
  )
}

const initialLabDraft = {
  age: '',
  weightKg: '',
  heightCm: '',
  biomarkerValues: initialBiomarkers,
  sessionDocumentIds: [] as string[],
  step: 0,
  /** Highest step the user has reached, so the stepper can jump back to it. */
  furthestStep: 0,
}

export function LabEntryPage() {
  const navigate = useNavigate()
  const { api, token, user } = useAuth()
  const { setDraft } = useSessionDraft()
  const draftKey = user ? `lab.${user.userId}` : null
  // Read before the hook writes, so "picking up where you left off" reflects the previous visit.
  const [resumedFrom] = useState(() => draftSavedAt(draftKey))
  // The lab draft (values and current step) survives leaving the page, a refresh, or closing the tab.
  const [labDraft, setLabDraft, clearLabDraft] = usePersistentState(draftKey, initialLabDraft)
  const { age, weightKg, heightCm, biomarkerValues, sessionDocumentIds } = labDraft
  const stepIndex = Math.min(Math.max(labDraft.step ?? 0, 0), labSteps.length - 1)
  const furthestStep = Math.max(labDraft.furthestStep ?? 0, stepIndex)
  const step = labSteps[stepIndex]
  const setAge = (value: string) => setLabDraft((current) => ({ ...current, age: value }))
  const setWeightKg = (value: string) => setLabDraft((current) => ({ ...current, weightKg: value }))
  const setHeightCm = (value: string) => setLabDraft((current) => ({ ...current, heightCm: value }))
  const setBiomarkerValues = (
    update: (current: Record<ActiveBiomarkerKey, string>) => Record<ActiveBiomarkerKey, string>,
  ) => setLabDraft((current) => ({ ...current, biomarkerValues: update(current.biomarkerValues) }))
  const setSessionDocumentIds = (update: (current: string[]) => string[]) =>
    setLabDraft((current) => ({ ...current, sessionDocumentIds: update(current.sessionDocumentIds) }))
  /** Steps the user tried to leave while they had errors; their errors stay visible. */
  const [attemptedSteps, setAttemptedSteps] = useState<Set<LabStepId>>(() => new Set())
  const [showResume, setShowResume] = useState(() => Boolean(resumedFrom) && hasLabDraftContent(labDraft))
  const [documents, setDocuments] = useState<LabDocumentRecord[]>([])
  const [upload, setUpload] = useState<UploadState>({ phase: 'idle', message: '' })
  const lastFileRef = useRef<File | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const stepHeadingRef = useRef<HTMLHeadingElement>(null)
  const isUploading = ['preparing', 'uploading', 'scanning', 'saving'].includes(upload.phase)
  const ageInputRef = useRef<HTMLInputElement>(null)
  const weightInputRef = useRef<HTMLInputElement>(null)
  const heightInputRef = useRef<HTMLInputElement>(null)
  const biomarkerInputRefs = useRef<Partial<Record<BiomarkerKey, HTMLInputElement | null>>>({})
  const [latestScan, setLatestScan] = useState<{
    fileName: string
    extractedBiomarkers: Partial<Record<BiomarkerKey, ExtractedBiomarkerValue>>
    message: string
  } | null>(null)

  const input = buildInput({
    age,
    weightKg,
    heightCm,
    labDocumentIds: sessionDocumentIds,
    biomarkerValues,
  })
  const validation = validateLabSessionInput(input)
  const errorsByStep = useMemo(() => {
    const grouped = new Map<LabStepId, string[]>()
    validation.errors.forEach((error) => {
      const owner = stepForValidationMessage(error)
      grouped.set(owner, [...(grouped.get(owner) ?? []), error])
    })
    return grouped
  }, [validation.errors])
  const stepErrors = step.id === 'review' ? validation.errors : errorsByStep.get(step.id) ?? []
  const showStepErrors = attemptedSteps.has(step.id)
  const friendlyValues = { weightKg, heightCm }

  useEffect(() => {
    if (!token) return
    api
      .listRecordData<LabDocumentRecord>(token, 'lab-documents')
      .then(setDocuments)
      .catch(() => setDocuments([]))
  }, [api, token])

  useEffect(() => () => abortRef.current?.abort(), [])

  function goToStep(index: number, { focusHeading = true } = {}) {
    const next = Math.min(Math.max(index, 0), labSteps.length - 1)
    setLabDraft((current) => ({
      ...current,
      step: next,
      furthestStep: Math.max(current.furthestStep ?? 0, next),
    }))
    setShowResume(false)
    if (focusHeading) {
      queueMicrotask(() => {
        stepHeadingRef.current?.focus()
        stepHeadingRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
      })
    }
  }

  function stepStatus(index: number): StepStatus {
    const id = labSteps[index].id
    if (index === stepIndex) return 'current'
    if (id !== 'review' && attemptedSteps.has(id) && (errorsByStep.get(id)?.length ?? 0) > 0) return 'error'
    if (index < furthestStep || (index <= furthestStep && id !== 'review')) return 'complete'
    return 'upcoming'
  }

  function fieldError(message: string | undefined) {
    if (!message || !(showStepErrors || attemptedSteps.has(stepForValidationMessage(message)))) return undefined
    return friendlyValidationMessage(message, friendlyValues)
  }

  function errorFor(prefix: string) {
    return fieldError(validation.errors.find((error) => error.startsWith(prefix)))
  }

  function focusValidationError(message: string) {
    const owner = labSteps.findIndex((entry) => entry.id === stepForValidationMessage(message))
    if (owner !== stepIndex) goToStep(owner, { focusHeading: false })
    // Wait for the owning step to render before moving focus into it.
    window.setTimeout(() => {
      if (message.startsWith('age')) return ageInputRef.current?.focus()
      if (message.startsWith('weightKg') || message.startsWith('bmi')) return weightInputRef.current?.focus()
      if (message.startsWith('heightCm')) return heightInputRef.current?.focus()
      const biomarkerKey = allBiomarkers.find((key) => message.startsWith(key))
      if (biomarkerKey) biomarkerInputRefs.current[biomarkerKey]?.focus()
    }, 0)
  }

  function nextStep() {
    if (stepErrors.length > 0) {
      setAttemptedSteps((current) => new Set(current).add(step.id))
      queueMicrotask(() => focusValidationError(stepErrors[0]))
      return
    }
    goToStep(stepIndex + 1)
  }

  function submitLabEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (step.id !== 'review') {
      nextStep()
      return
    }

    if (!validation.isValid) {
      setAttemptedSteps(new Set(labSteps.map((entry) => entry.id)))
      return
    }

    setDraft({ input, validation })
    navigate('/questionnaire')
  }

  function startOver() {
    clearLabDraft()
    setAttemptedSteps(new Set())
    setLatestScan(null)
    setUpload({ phase: 'idle', message: '' })
    setShowResume(false)
  }

  async function uploadLabResultFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await scanFile(file)
  }

  async function scanFile(originalFile: File) {
    if (!token) return
    lastFileRef.current = originalFile

    if (!supportedUploadTypes.includes(originalFile.type)) {
      setUpload({
        phase: 'error',
        fileName: originalFile.name,
        message: 'This file type is not supported. Upload a PDF, photo (JPG, PNG, WEBP), DOCX, or text file.',
      })
      lastFileRef.current = null
      return
    }

    const controller = new AbortController()
    abortRef.current = controller

    try {
      setUpload({ phase: 'preparing', fileName: originalFile.name, message: 'Optimizing the file for a faster upload...' })
      const prepared = await prepareLabUpload(originalFile)
      const file = prepared.file
      if (file.size > MAX_UPLOAD_BYTES) {
        setUpload({
          phase: 'error',
          fileName: originalFile.name,
          message: `This file is ${formatBytes(file.size)}. Lab result files must be 6 MB or smaller. Try a PDF or a smaller photo.`,
        })
        lastFileRef.current = null
        return
      }

      const sizeNote = prepared.wasCompressed
        ? `Photo reduced from ${formatBytes(prepared.originalSize)} to ${formatBytes(file.size)} for a faster upload.`
        : `File size ${formatBytes(file.size)}.`
      const dataUrl = await readFileAsDataUrl(file)
      setUpload({ phase: 'uploading', fileName: originalFile.name, progress: 0, message: sizeNote })

      const scan = await api.scanLabDocumentWithProgress<{
        extractionStatus: LabDocumentRecord['extractionStatus']
        extractedTextPreview: string
        extractedBiomarkers: Partial<Record<BiomarkerKey, ExtractedBiomarkerValue>>
        scanMessage: string
      }>(token, dataUrl, {
        signal: controller.signal,
        onUploadProgress: (fraction) =>
          setUpload((current) => ({ ...current, progress: Math.round(fraction * 100) })),
        onUploadComplete: () =>
          setUpload((current) => ({
            ...current,
            phase: 'scanning',
            progress: undefined,
            message: 'Upload finished. Reading the lab values can take up to 30 seconds for photos.',
          })),
      })

      setUpload((current) => ({ ...current, phase: 'saving', message: 'Saving the file to your account...' }))
      const record: LabDocumentRecord = {
        documentId: createDocumentId(),
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        uploadedAt: new Date().toISOString(),
        dataUrl,
        extractionStatus: scan.extractionStatus,
        extractedTextPreview: scan.extractedTextPreview,
        extractedBiomarkers: scan.extractedBiomarkers,
        scanMessage: scan.scanMessage,
      }

      await api.createRecord<LabDocumentRecord>(token, 'lab-documents', record)
      setDocuments((current) => [record, ...current])
      setSessionDocumentIds((current) => [record.documentId, ...current])
      setLatestScan({
        fileName: originalFile.name,
        extractedBiomarkers: scan.extractedBiomarkers ?? {},
        message: scan.scanMessage,
      })
      const foundCount = Object.keys(scan.extractedBiomarkers ?? {}).length
      const failed = scan.extractionStatus === 'scan-failed' || foundCount === 0
      setUpload({
        phase: failed ? 'warning' : 'done',
        fileName: originalFile.name,
        message: failed
          ? `${scan.scanMessage} The file was saved, but no lab values were found. Try a sharper, well-lit photo, or type the values into the form.`
          : `${scan.scanMessage} Found ${foundCount} of ${allBiomarkers.length} values. Check them against your report before applying.`,
      })
      lastFileRef.current = null
      notifyRecordsChanged()
    } catch (error) {
      setUpload({ phase: 'error', fileName: originalFile.name, message: friendlyUploadError(error) })
    } finally {
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  function cancelUpload() {
    abortRef.current?.abort()
  }

  function retryUpload() {
    if (lastFileRef.current) void scanFile(lastFileRef.current)
  }

  function applyExtractedBiomarkers() {
    if (!latestScan) return
    const compatibleEntries = Object.entries(latestScan.extractedBiomarkers).filter(([key, entry]) =>
      entry && allBiomarkers.includes(key as ActiveBiomarkerKey) &&
      entry.unit.trim().toLowerCase() === referenceRanges[key as ActiveBiomarkerKey].unit.toLowerCase(),
    )
    const skipped = Object.keys(latestScan.extractedBiomarkers).length - compatibleEntries.length
    setBiomarkerValues((current) => {
      const next = { ...current }
      compatibleEntries.forEach(([key, entry]) => {
        if (entry) {
          next[key as ActiveBiomarkerKey] = String(entry.value)
        }
      })
      return next
    })
    setUpload((current) => ({
      ...current,
      phase: 'done',
      message: skipped
        ? 'Values with matching units were copied. Values in other units were skipped: type them in after checking your report.'
        : `Extracted values were copied into the form. Check each one against your report on the following steps.`,
    }))
  }

  function renderBiomarkerField(key: ActiveBiomarkerKey) {
    const range = referenceRanges[key]
    const entry = validation.validatedBiomarkers[key]
    const error = errorFor(key)
    const isFlagged = Boolean(entry?.isFlagged)
    const hasValue = biomarkerValues[key].trim().length > 0
    const needsClinicalReview = assayDependentBiomarkers.has(key)
    const isRequired = requiredNewBiomarkers.includes(key)

    return (
      <Field
        error={error}
        errorId={`biomarker-${key}-error`}
        hint={
          <InfoTip term={`${range.label} (${unitGlossary[range.unit]?.term ?? range.unit})`}>
            {biomarkerGlossary[key].plain}
            {unitGlossary[range.unit] ? (
              <span className="mt-2 block text-slate-500">Unit: {unitGlossary[range.unit].plain}</span>
            ) : null}
            {needsClinicalReview ? (
              <span className="mt-2 block text-slate-500">{findGeneralTerm('Clinician review')?.plain}</span>
            ) : null}
          </InfoTip>
        }
        key={key}
        label={`${range.label} (${range.unit})`}
        required={isRequired}
      >
        <input
          aria-describedby={error ? `biomarker-${key}-error` : undefined}
          aria-invalid={Boolean(error)}
          aria-label={range.label}
          aria-required={isRequired}
          className={fieldControlClass}
          id={`biomarker-${key}`}
          inputMode="decimal"
          onChange={(event) =>
            setBiomarkerValues((current) => ({
              ...current,
              [key]: event.target.value,
            }))
          }
          ref={(element) => {
            biomarkerInputRefs.current[key] = element
          }}
          required={isRequired}
          step="any"
          type="number"
          value={biomarkerValues[key]}
        />
        {hasValue && !error ? (
          <span className="mt-1.5 block">
            <StatusBadge tone={needsClinicalReview ? 'neutral' : isFlagged ? 'warning' : 'success'}>
              {needsClinicalReview ? 'clinician review' : rangeLabel(entry?.direction)}
            </StatusBadge>
          </span>
        ) : null}
      </Field>
    )
  }

  const stepIntro: Record<LabStepId, string> = {
    about: 'Weight and height are used only to calculate BMI. Range flags are for review with your care team.',
    lipids: 'Copy each value exactly as printed on your report, in the units shown.',
    glucose: 'Fasting glucose is measured after not eating for at least 8 hours. HbA1c reflects the last 2 to 3 months.',
    hormones: 'Hormone and thyroid results are recorded for clinician review, not automatically classified, because lab methods differ.',
    review: 'Check each value against your report. Use Edit to change a section before continuing to the questionnaire.',
  }

  return (
    <form
      className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.75fr)]"
      noValidate
      onSubmit={submitLabEntry}
    >
      <Panel title="Lab result entry">
        {showResume ? (
          <Notice className="mb-5">
            <span className="font-semibold">Picking up where you left off</span>
            {resumedFrom ? <> (saved {formatSavedAt(resumedFrom)})</> : null}. Your entries are kept on this device for 7 days.{' '}
            <button
              className="font-semibold text-indigo-700 underline underline-offset-2 hover:text-indigo-800"
              onClick={startOver}
              type="button"
            >
              Start over
            </button>
          </Notice>
        ) : null}

        <Stepper
          currentIndex={stepIndex}
          label="Lab entry steps"
          onSelect={(index) => {
            if (index <= furthestStep) goToStep(index)
          }}
          statusFor={stepStatus}
          steps={[...labSteps]}
        />

        <div className="mt-6">
          <h3
            className="scroll-mt-24 text-lg font-semibold text-slate-950 outline-none"
            ref={stepHeadingRef}
            tabIndex={-1}
          >
            {step.title}
          </h3>
          <p className="mt-1 max-w-[65ch] text-sm leading-6 text-slate-600">{stepIntro[step.id]}</p>
        </div>

        {showStepErrors && stepErrors.length > 0 && step.id !== 'review' ? (
          <div aria-live="assertive" className="mt-4 rounded-[12px] border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900" role="alert">
            <p className="font-semibold">
              {stepErrors.length === 1 ? 'Fix 1 field to continue' : `Fix ${stepErrors.length} fields to continue`}
            </p>
            <ul className="mt-1 space-y-1">
              {stepErrors.map((error) => {
                const targetId = validationErrorTargetId(error)
                return (
                  <li key={error}>
                    <a
                      className="rounded-sm underline decoration-rose-300 underline-offset-2 focus:outline-none focus:ring-4 focus:ring-rose-100"
                      href={targetId ? `#${targetId}` : undefined}
                      onClick={(event) => {
                        event.preventDefault()
                        focusValidationError(error)
                      }}
                    >
                      {friendlyValidationMessage(error, friendlyValues)}
                    </a>
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}

        <div className="mt-5">
          {step.id === 'about' ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field error={errorFor('age')} errorId="age-error" label="Age" required>
                  <input
                    aria-describedby={errorFor('age') ? 'age-error' : undefined}
                    aria-invalid={Boolean(errorFor('age'))}
                    aria-label="Age"
                    aria-required="true"
                    className={fieldControlClass}
                    id="age"
                    inputMode="numeric"
                    min={18}
                    onChange={(event) => setAge(event.target.value)}
                    ref={ageInputRef}
                    required
                    type="number"
                    value={age}
                  />
                </Field>
                <Field
                  hint={<InfoTip term="BMI">{findGeneralTerm('BMI')?.plain}</InfoTip>}
                  label="BMI (calculated)"
                >
                  <input
                    aria-label="BMI auto-calculated"
                    className={`${fieldControlClass} bg-slate-50 text-slate-600`}
                    placeholder="Fills in from weight and height"
                    readOnly
                    value={input.bmi ? String(input.bmi) : ''}
                  />
                </Field>
                <Field error={errorFor('weightKg') ?? errorFor('bmi')} errorId="weight-kg-error" label="Weight (kg)" required>
                  <input
                    aria-describedby={errorFor('weightKg') ? 'weight-kg-error' : undefined}
                    aria-invalid={Boolean(errorFor('weightKg'))}
                    aria-label="Weight in kilograms"
                    aria-required="true"
                    className={fieldControlClass}
                    id="weight-kg"
                    inputMode="decimal"
                    min={20}
                    onChange={(event) => setWeightKg(event.target.value)}
                    ref={weightInputRef}
                    required
                    step="0.1"
                    type="number"
                    value={weightKg}
                  />
                </Field>
                <Field error={errorFor('heightCm')} errorId="height-cm-error" label="Height (cm)" required>
                  <input
                    aria-describedby={errorFor('heightCm') ? 'height-cm-error' : undefined}
                    aria-invalid={Boolean(errorFor('heightCm'))}
                    aria-label="Height in centimeters"
                    aria-required="true"
                    className={fieldControlClass}
                    id="height-cm"
                    inputMode="decimal"
                    min={80}
                    onChange={(event) => setHeightCm(event.target.value)}
                    ref={heightInputRef}
                    required
                    step="0.1"
                    type="number"
                    value={heightCm}
                  />
                </Field>
              </div>
              <p className="mt-3 text-xs leading-5 text-slate-600">
                For Asian adults, BMI 23 kg/m² is a diabetes screening threshold when other risk factors are present; BMI alone does not diagnose PCOS.
              </p>
            </>
          ) : null}

          {step.id === 'lipids' || step.id === 'glucose' || step.id === 'hormones' ? (
            <div className="grid gap-4 md:grid-cols-2">{biomarkerGroups[step.id].map((key) => renderBiomarkerField(key))}</div>
          ) : null}

          {step.id === 'review' ? (
            <LabReview
              errors={validation.errors}
              friendlyValues={friendlyValues}
              input={input}
              onEdit={(index) => goToStep(index)}
              onFixError={focusValidationError}
              showErrors={attemptedSteps.has('review')}
              validation={validation}
            />
          ) : null}
        </div>

        <StepNav
          aside={
            hasLabDraftContent(labDraft) ? (
              <button
                className="text-sm font-medium text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline"
                onClick={() => {
                  if (window.confirm('Clear every value in this lab entry and start over?')) startOver()
                }}
                type="button"
              >
                Clear form
              </button>
            ) : null
          }
          final={
            step.id === 'review' ? (
              <PrimaryButton type="submit">
                <ClipboardList size={18} />
                Continue to questionnaire
              </PrimaryButton>
            ) : undefined
          }
          nextLabel={`Next: ${labSteps[stepIndex + 1]?.title ?? ''}`}
          onBack={stepIndex > 0 ? () => goToStep(stepIndex - 1) : undefined}
          onNext={nextStep}
        />
      </Panel>

      <div className="space-y-6">
        <Panel
          description="Upload a PDF, photo, DOCX, or text file and EndoBridge fills in the values it can read. You review every value before it is used."
          title="Fill in from your report"
        >
          <label
            aria-disabled={isUploading}
            className={`flex min-h-32 flex-col items-center justify-center gap-2 rounded-[14px] border-2 border-dashed px-4 py-5 text-center transition focus-within:ring-4 focus-within:ring-indigo-100 ${
              isUploading
                ? 'cursor-wait border-slate-300 bg-slate-50'
                : 'cursor-pointer border-indigo-300 bg-indigo-50/60 hover:border-indigo-500 hover:bg-indigo-50'
            }`}
          >
            <span className="flex size-11 items-center justify-center rounded-full bg-white text-indigo-700 shadow-sm">
              <Upload size={20} />
            </span>
            <span className="text-sm font-semibold text-slate-900">
              {isUploading ? 'Scanning in progress...' : 'Tap to upload your lab result'}
            </span>
            <span className="text-xs text-slate-600">PDF, JPG, PNG, WEBP, DOCX, or TXT, up to 6 MB. Large photos are shrunk automatically.</span>
            <input
              accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.txt,application/pdf,image/png,image/jpeg,image/webp,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              aria-label="Upload lab result"
              className="sr-only"
              disabled={isUploading}
              onChange={uploadLabResultFile}
              type="file"
            />
          </label>
          {upload.phase !== 'idle' ? (
            <UploadStatus
              onCancel={cancelUpload}
              onRetry={lastFileRef.current ? retryUpload : undefined}
              upload={upload}
            />
          ) : null}
          {latestScan && Object.keys(latestScan.extractedBiomarkers).length > 0 ? (
            <div className="mt-4 rounded-[12px] border border-emerald-200 bg-emerald-50 p-3">
              <p className="text-sm font-semibold text-emerald-950">
                Extracted from {latestScan.fileName}
              </p>
              <dl className="mt-3 grid gap-2 text-sm">
                {Object.values(latestScan.extractedBiomarkers).map((entry) =>
                  entry ? (
                    <div className="flex justify-between gap-3" key={entry.key}>
                      <dt className="text-emerald-900">{referenceRanges[entry.key].label}</dt>
                      <dd className="font-medium tabular-nums text-emerald-950">
                        {entry.value} {entry.unit}
                      </dd>
                    </div>
                  ) : null,
                )}
              </dl>
              <PrimaryButton className="mt-3" onClick={applyExtractedBiomarkers} type="button">
                Apply extracted values
              </PrimaryButton>
            </div>
          ) : null}
          {documents.length > 0 ? (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer font-medium text-slate-700 hover:text-slate-950">
                Recently uploaded files ({documents.length})
              </summary>
              <div className="mt-2 space-y-2">
                {documents.slice(0, 4).map((document) => (
                  <div className="rounded-[12px] bg-slate-50 p-3" key={document.documentId}>
                    <p className="truncate font-medium text-slate-900">{document.fileName}</p>
                    <p className="text-slate-600">
                      {document.scanMessage ?? 'Available for personal reference.'} Uploaded{' '}
                      {new Date(document.uploadedAt).toLocaleString()}.
                    </p>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </Panel>

        <Panel title="Flags so far">
          {validation.flags.length > 0 ? (
            <ul className="space-y-2 text-sm text-slate-700">
              {validation.flags.map((flag) => {
                const key = allBiomarkers.find((entry) => flag.startsWith(entry))
                const direction = flag.endsWith('high') ? 'above' : 'below'
                return (
                  <li className="flex items-start gap-2" key={flag}>
                    <AlertTriangle aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600" size={15} />
                    {key ? `${referenceRanges[key].label} is ${direction} the general reference range.` : flag}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="flex items-start gap-2 text-sm text-slate-600">
              <Info aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" size={15} />
              No values outside the general reference ranges yet. Flags are observations to discuss with your care team, not a diagnosis.
            </p>
          )}
        </Panel>
      </div>
    </form>
  )
}

function LabReview({
  input,
  validation,
  errors,
  showErrors,
  friendlyValues,
  onEdit,
  onFixError,
}: {
  input: LabSessionInput
  validation: ReturnType<typeof validateLabSessionInput>
  errors: string[]
  showErrors: boolean
  friendlyValues: { weightKg?: string; heightCm?: string }
  onEdit: (stepIndex: number) => void
  onFixError: (message: string) => void
}) {
  const sections = labSteps.filter((entry) => entry.id !== 'review')

  return (
    <div className="space-y-4">
      {errors.length > 0 ? (
        <div className="rounded-[12px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" role={showErrors ? 'alert' : 'status'}>
          <p className="font-semibold">
            {errors.length === 1 ? '1 value still needs attention' : `${errors.length} values still need attention`}
          </p>
          <ul className="mt-1 space-y-1">
            {errors.map((error) => (
              <li key={error}>
                <button
                  className="text-left underline decoration-amber-400 underline-offset-2 hover:text-amber-800"
                  onClick={() => onFixError(error)}
                  type="button"
                >
                  {friendlyValidationMessage(error, friendlyValues)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {sections.map((section) => {
        const index = labSteps.findIndex((entry) => entry.id === section.id)
        const rows: { label: string; value: string; badge?: { tone: 'success' | 'warning' | 'neutral'; text: string } }[] =
          section.id === 'about'
            ? [
                { label: 'Age', value: Number.isFinite(input.age) && input.age > 0 ? String(input.age) : 'Not entered' },
                { label: 'Weight', value: input.weightKg ? `${input.weightKg} kg` : 'Not entered' },
                { label: 'Height', value: input.heightCm ? `${input.heightCm} cm` : 'Not entered' },
                { label: 'BMI', value: input.bmi ? `${input.bmi} kg/m²` : 'Not calculated' },
              ]
            : biomarkerGroups[section.id as keyof typeof biomarkerGroups].map((key) => {
                const range = referenceRanges[key]
                const entry = validation.validatedBiomarkers[key]
                const raw = input.biomarkers[key]
                const review = assayDependentBiomarkers.has(key)
                return {
                  label: range.label,
                  value: raw ? `${raw.value} ${range.unit}` : 'Not entered',
                  badge: entry
                    ? {
                        tone: review ? 'neutral' : entry.isFlagged ? 'warning' : 'success',
                        text: review ? 'clinician review' : rangeLabel(entry.direction),
                      }
                    : undefined,
                }
              })

        return (
          <section className="rounded-[12px] border border-slate-200" key={section.id}>
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3 py-2">
              <h4 className="text-sm font-semibold text-slate-950">{section.title}</h4>
              <button
                aria-label={`Edit ${section.title}`}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-[8px] px-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
                onClick={() => onEdit(index)}
                type="button"
              >
                <Pencil aria-hidden="true" size={14} />
                Edit
              </button>
            </div>
            <dl className="divide-y divide-slate-100">
              {rows.map((row) => (
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm" key={row.label}>
                  <dt className="text-slate-600">{row.label}</dt>
                  <dd className="flex items-center gap-2 font-medium tabular-nums text-slate-950">
                    <span className={row.value.startsWith('Not ') ? 'font-normal text-slate-400' : ''}>{row.value}</span>
                    {row.badge ? <StatusBadge tone={row.badge.tone}>{row.badge.text}</StatusBadge> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )
      })}

      <p className="flex items-start gap-2 text-xs leading-5 text-slate-600">
        <FileText aria-hidden="true" className="mt-0.5 shrink-0" size={14} />
        Range flags use general reference ranges; your lab&apos;s ranges may differ. Nothing is saved until you finish the questionnaire.
      </p>
    </div>
  )
}

function UploadStatus({
  upload,
  onCancel,
  onRetry,
}: {
  upload: UploadState
  onCancel: () => void
  onRetry?: () => void
}) {
  const busy = ['preparing', 'uploading', 'scanning', 'saving'].includes(upload.phase)
  const steps: UploadPhase[] = ['preparing', 'uploading', 'scanning', 'saving']
  const activeStep = steps.indexOf(upload.phase)
  const tone =
    upload.phase === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-900'
      : upload.phase === 'warning'
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : upload.phase === 'done'
          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
          : 'border-indigo-200 bg-white text-slate-800'
  const Icon = busy ? Loader2 : upload.phase === 'error' || upload.phase === 'warning' ? AlertTriangle : CheckCircle2

  return (
    <div
      aria-live="polite"
      className={`mt-3 rounded-[12px] border p-3 text-sm ${tone}`}
      role={upload.phase === 'error' ? 'alert' : 'status'}
    >
      <div className="flex items-start gap-2">
        <Icon aria-hidden="true" className={`mt-0.5 shrink-0 ${busy ? 'animate-spin text-indigo-600' : ''}`} size={17} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {uploadPhaseLabel[upload.phase]}
            {upload.phase === 'uploading' && upload.progress !== undefined ? ` ${upload.progress}%` : ''}
          </p>
          {upload.fileName ? <p className="truncate text-xs opacity-80">{upload.fileName}</p> : null}
          <p className="mt-1 leading-5">{upload.message}</p>
        </div>
      </div>
      {busy ? (
        <>
          <ol aria-label="Upload steps" className="mt-3 grid grid-cols-4 gap-1">
            {steps.map((step, index) => (
              <li
                className={`h-1.5 rounded-full ${index < activeStep ? 'bg-indigo-600' : index === activeStep ? 'animate-pulse bg-indigo-400' : 'bg-slate-200'}`}
                key={step}
              >
                <span className="sr-only">{uploadPhaseLabel[step]}</span>
              </li>
            ))}
          </ol>
          {upload.phase === 'uploading' && upload.progress !== undefined ? (
            <div
              aria-label="Upload progress"
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={upload.progress}
              className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"
              role="progressbar"
            >
              <div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${upload.progress}%` }} />
            </div>
          ) : null}
          {upload.phase === 'uploading' || upload.phase === 'scanning' ? (
            <SecondaryButton className="mt-3 min-h-9 px-3 text-xs" onClick={onCancel}>
              <X size={14} />
              Cancel
            </SecondaryButton>
          ) : null}
        </>
      ) : null}
      {upload.phase === 'error' && onRetry ? (
        <SecondaryButton className="mt-3 min-h-9 px-3 text-xs" onClick={onRetry}>
          <RotateCcw size={14} />
          Retry
        </SecondaryButton>
      ) : null}
    </div>
  )
}
