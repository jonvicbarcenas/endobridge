import { useEffect, useState } from 'react'
import { ArrowLeft, AlertTriangle, Sparkles } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { InsightReport } from '../components/InsightReport'
import { SymptomSeverityBadge } from '../components/SymptomSeverityBadge'
import { ResultRangeBars } from '../components/LabCharts'
import { Notice, Panel, PrimaryButton, StatusBadge } from '../components/ui'
import { questionBank } from '../config/questionBank'
import { referenceRanges } from '../config/referenceRanges'
import { buildSessionSymptomHistory } from '../engines/symptomHistoryEngine'
import { InsufficientDataError, scoreSession } from '../engines/scoringEngine'
import { notifyRecordsChanged } from '../context/records'
import { useAuth } from '../context/auth'
import { BackendApiError } from '../services/backendApiService'
import type { InsightReport as InsightReportType, SynthesisOutput } from '../types/insight'
import type { DailyLogRecord, LabDocumentRecord } from '../types/monitoring'
import type {
  BiomarkerEntry,
  BiomarkerKey,
  LabSession,
  MedicationRecord,
  SymptomEntry,
} from '../types/session'

function questionLabel(questionId: string) {
  return questionBank.find((question) => question.id === questionId)?.label ?? 'Other answer'
}

function formatAnswer(answer: unknown) {
  if (answer === null || answer === undefined || answer === '') return 'Skipped'
  if (Array.isArray(answer)) return answer.length ? answer.join(', ') : 'Skipped'
  return String(answer)
}

export function SessionDetailPage() {
  const { sessionId } = useParams()
  const { api, token } = useAuth()
  const [sessions, setSessions] = useState<LabSession[]>([])
  const [session, setSession] = useState<LabSession | null>(null)
  const [symptoms, setSymptoms] = useState<SymptomEntry[]>([])
  const [dailyLogs, setDailyLogs] = useState<DailyLogRecord[]>([])
  const [labDocuments, setLabDocuments] = useState<LabDocumentRecord[]>([])
  const [medications, setMedications] = useState<MedicationRecord[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [isGeneratingReport, setIsGeneratingReport] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  const activeMedications = medications.filter((medication) => medication.isActive)

  useEffect(() => {
    if (!token || !sessionId) return

    Promise.all([
      api.listRecordData<LabSession>(token, 'lab-sessions'),
      api.listRecordData<SymptomEntry>(token, 'symptoms'),
      api.listRecordData<DailyLogRecord>(token, 'daily-logs'),
      api.listRecordData<LabDocumentRecord>(token, 'lab-documents'),
      api.listRecordData<MedicationRecord>(token, 'medications'),
    ])
      .then(([nextSessions, nextSymptoms, nextDailyLogs, nextLabDocuments, nextMedications]) => {
        setSessions(nextSessions)
        setSession(nextSessions.find((entry) => entry.sessionId === sessionId) ?? null)
        setSymptoms(nextSymptoms)
        setDailyLogs(nextDailyLogs)
        setLabDocuments(nextLabDocuments)
        setMedications(nextMedications)
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setIsLoading(false))
  }, [api, sessionId, token])

  if (isLoading) {
    return (
      <Panel title="Loading session">
        <p className="text-sm text-slate-600">Loading this lab session…</p>
      </Panel>
    )
  }

  if (loadFailed) {
    return (
      <Panel title="Session could not be loaded">
        <Notice tone="error">Check your connection, then refresh the page to try again.</Notice>
        <Link
          className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          to="/history"
        >
          <ArrowLeft size={17} />
          Back to history
        </Link>
      </Panel>
    )
  }

  if (!session) {
    return (
      <Panel title="Session not found">
        <p className="text-sm text-slate-600">
          This session is no longer available in your account.
        </p>
        <Link
          className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-[10px] bg-slate-950 px-4 text-sm font-semibold text-white hover:bg-slate-800"
          to="/history"
        >
          <ArrowLeft size={17} />
          Back to history
        </Link>
      </Panel>
    )
  }

  // Retired markers from older sessions are kept in storage but not shown.
  const displayedSession: LabSession = {
    ...session,
    biomarkers: Object.fromEntries(
      Object.entries(session.biomarkers).filter(
        (entry): entry is [BiomarkerKey, BiomarkerEntry] => Boolean(entry[1]) && !['amh', 'lhFshRatio', 'dheas'].includes(entry[0]),
      ),
    ),
  }
  const sessionSymptomRows = buildSessionSymptomHistory([session], symptoms)[0]?.rows ?? []

  let synthesis: SynthesisOutput | null = null
  let contributorError: 'insufficient' | 'unknown' | null = null

  try {
      synthesis = scoreSession(session, {
      sessions,
      symptoms,
      dailyLogs,
      labDocuments,
    })
  } catch (error) {
    contributorError = error instanceof InsufficientDataError ? 'insufficient' : 'unknown'
  }

  async function handleGenerateInsight() {
    if (!session || !synthesis || isGeneratingReport) return

    setIsGeneratingReport(true)
    setReportError(null)

    try {
      if (!token) return
      const insightReport = await api.generateReport<InsightReportType>(token, session.sessionId)
      const updatedSession = { ...session, insightReport }
      setSession(updatedSession)
      notifyRecordsChanged()
    } catch (error) {
      if (error instanceof BackendApiError && error.status === 422) {
        setReportError(
          'The generated report was blocked because it did not stay within EndoBridge safety limits. Please retry later.',
        )
      } else if (error instanceof BackendApiError && error.status === 503) {
        setReportError('Insight generation is temporarily unavailable. Please retry later.')
      } else {
        setReportError(
          error instanceof BackendApiError && error.message
            ? error.message
            : 'Insight report could not be generated safely. Please retry later.',
        )
      }
    } finally {
      setIsGeneratingReport(false)
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <Link
          className="inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          to="/history"
        >
          <ArrowLeft size={17} />
          Back to history
        </Link>
      </div>

      <Panel title={`Lab session, ${new Date(session.timestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}`}>
        <dl className="grid gap-3 text-sm md:grid-cols-4">
          <div>
            <dt className="font-medium text-slate-900">Saved</dt>
            <dd className="text-slate-600">{new Date(session.timestamp).toLocaleString()}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Age</dt>
            <dd className="text-slate-600">{session.supplementary.age}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">BMI</dt>
            <dd className="text-slate-600">{session.supplementary.bmi ?? 'Not provided'}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Measurements</dt>
            <dd className="text-slate-600">
              {session.supplementary.weightKg && session.supplementary.heightCm
                ? `${session.supplementary.weightKg} kg, ${session.supplementary.heightCm} cm`
                : 'Not provided'}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Cycle</dt>
            <dd className="text-slate-600">
              {session.supplementary.cycleRegularity ?? 'Not provided'}
            </dd>
          </div>
        </dl>
      </Panel>

      <Panel title="Uploaded lab result context">
        {synthesis && synthesis.labDocumentContext.length > 0 ? (
          <div className="grid gap-3 md:grid-cols-2">
            {synthesis.labDocumentContext.map((document) => (
              <div className="rounded-[12px] border border-slate-200 bg-slate-50 p-3" key={document.documentId}>
                <p className="text-sm font-semibold text-slate-950">{document.fileName}</p>
                <p className="mt-1 text-sm text-slate-600">{document.scanMessage}</p>
                {document.extractedTextPreview ? (
                  <p className="mt-2 line-clamp-3 text-xs leading-5 text-slate-500">
                    {document.extractedTextPreview}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-600">
            No uploaded lab result file is linked to this session.
          </p>
        )}
      </Panel>

      <Panel title="Daily logs included in the report">
        <p className="mb-3 text-sm leading-6 text-slate-600">
          Logs from 7 days before to 3 days after this session are summarised in the report. Your
          logs themselves are not changed.
        </p>
        {synthesis && synthesis.dailyLogSummary.length > 0 ? (
          <div className="space-y-3">
            {synthesis.dailyLogSummary.map((log) => (
              <div className="rounded-[12px] border border-slate-200 bg-slate-50 p-3" key={log.logId}>
                <p className="text-sm font-semibold text-slate-950">
                  {new Date(log.date).toLocaleDateString()}
                </p>
                <p className="mt-1 text-sm leading-6 text-slate-700">{log.plainLanguage}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-600">
            No daily logs fall within 7 days before or 3 days after this session.
          </p>
        )}
      </Panel>

      <Panel
        description="Each bar shows the general reference range (green) and where your value sits. Testosterone, insulin and thyroid ranges differ between labs, so compare those with the range on your report."
        title="Results compared with reference ranges"
      >
        <ResultRangeBars session={displayedSession} />
        <p className="mt-4 text-sm">
          <Link className="font-semibold text-indigo-700 hover:underline" to="/history">
            See how these values changed over time
          </Link>
        </p>
      </Panel>

      <Panel title="Questionnaire answers">
        {session.questionnaire && Object.keys(session.questionnaire).length > 0 ? (
          <dl className="space-y-3 text-sm">
            {Object.entries(session.questionnaire).map(([questionId, answer]) => (
              <div className="rounded-[12px] bg-slate-50 p-3" key={questionId}>
                <dt className="font-medium text-slate-900">{questionLabel(questionId)}</dt>
                <dd className="mt-1 text-slate-600">{formatAnswer(answer)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-slate-600">No questionnaire answers were saved.</p>
        )}
      </Panel>

      <Panel title="Session symptoms">
        {sessionSymptomRows.length > 0 ? (
          <div className="grid gap-3 md:grid-cols-2">
            {sessionSymptomRows.map((symptom) => (
              <div className="rounded-[12px] border border-slate-200 bg-slate-50 p-3" key={symptom.symptomKey}>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-semibold text-slate-950">
                    {symptom.label}
                  </p>
                  {symptom.severity ? (
                    <SymptomSeverityBadge severity={symptom.severity} />
                  ) : (
                    <StatusBadge tone="neutral">Not logged</StatusBadge>
                  )}
                </div>
                <p className="mt-1 text-xs leading-5 text-slate-500">{symptom.description}</p>
                {symptom.note ? (
                  <p className="mt-2 text-sm leading-6 text-slate-600">{symptom.note}</p>
                ) : null}
                <p className="mt-2 text-xs text-slate-500">
                  {symptom.loggedAt
                    ? `Recorded ${new Date(symptom.loggedAt).toLocaleString()}`
                    : 'No saved entry for this category in this session.'}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-600">No symptom entries are linked to this session.</p>
        )}
      </Panel>

      <Panel title="Medication reminders">
        <p className="text-sm font-medium text-slate-900">
          {activeMedications.length}{' '}
          {activeMedications.length === 1 ? 'active reminder' : 'active reminders'} on your account
        </p>
        <p className="mt-1 text-sm text-slate-600">
          Medication names, doses and schedules are never sent to the AI report.
        </p>
      </Panel>

      <Panel
        description="Ranked by how far each value is outside its range. This ranking is calculated by EndoBridge, not by AI."
        title="Values that shape the report most"
      >
        {contributorError === 'insufficient' ? (
          <div className="flex gap-2 rounded-[12px] bg-amber-50 p-3 text-sm text-amber-800">
            <AlertTriangle className="mt-0.5 shrink-0" size={17} />
            This ranking needs the required lab values, and some are missing from this session.
          </div>
        ) : contributorError === 'unknown' ? (
          <p className="text-sm text-rose-700">The ranking could not be calculated for this session.</p>
        ) : synthesis && synthesis.topContributors.length > 0 ? (
          <ol className="space-y-3">
            {synthesis.topContributors.map((contributor) => (
              <li className="rounded-[12px] bg-slate-50 p-3" key={contributor.key}>
                <p className="text-sm font-semibold text-slate-950">
                  {contributor.rank}. {referenceRanges[contributor.key].label}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-slate-600">No value in this session is outside its range.</p>
        )}
      </Panel>

      <Panel title="Plain-language report">
        <div className="space-y-4">
          <p className="text-sm leading-6 text-slate-600">
            An AI-written summary of what this session&rsquo;s values and logs show. It describes
            observations only, and EndoBridge checks the wording against safety rules before showing it.
          </p>

          <PrimaryButton
            disabled={isGeneratingReport || contributorError !== null}
            onClick={handleGenerateInsight}
          >
            <Sparkles size={17} />
            {isGeneratingReport
              ? 'Writing report…'
              : session.insightReport
                ? 'Write a new report'
                : 'Write report'}
          </PrimaryButton>

          {reportError ? (
            <div className="flex gap-2 rounded-[12px] bg-rose-50 p-3 text-sm text-rose-800">
              <AlertTriangle className="mt-0.5 shrink-0" size={17} />
              {reportError}
            </div>
          ) : null}

          {session.insightReport ? (
            <InsightReport report={session.insightReport} session={session} />
          ) : (
            <p className="text-sm text-slate-600">No report has been written for this session yet.</p>
          )}
        </div>
      </Panel>
    </section>
  )
}
