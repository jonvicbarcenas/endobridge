import { ChevronRight, Download, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { LabTrendsPanel } from '../components/LabCharts'
import { EmptyState, Notice, Pagination, Panel, SecondaryButton, StatusBadge } from '../components/ui'
import { notifyRecordsChanged } from '../context/records'
import { useAuth } from '../context/auth'
import { biomarkerLabel } from '../engines/labTrendEngine'
import type { DailyLogRecord, LabDocumentRecord } from '../types/monitoring'
import type { BiomarkerKey, LabSession, MedicationRecord, SymptomEntry } from '../types/session'

export const SESSIONS_PER_PAGE = 8

function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`
}

function exportJson(data: unknown) {
  const date = new Date().toISOString().slice(0, 10)
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `endobridge-account-export-${date}.json`
  link.click()
  URL.revokeObjectURL(url)
}

export function HistoryPage() {
  const { api, token } = useAuth()
  const [sessions, setSessions] = useState<LabSession[]>([])
  const [symptoms, setSymptoms] = useState<SymptomEntry[]>([])
  const [medications, setMedications] = useState<MedicationRecord[]>([])
  const [dailyLogs, setDailyLogs] = useState<DailyLogRecord[]>([])
  const [documents, setDocuments] = useState<LabDocumentRecord[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [deleteError, setDeleteError] = useState(false)
  const [page, setPage] = useState(0)

  const load = useCallback(() => {
    if (!token) return
    Promise.all([
      api.listRecordData<LabSession>(token, 'lab-sessions'),
      api.listRecordData<SymptomEntry>(token, 'symptoms'),
      api.listRecordData<MedicationRecord>(token, 'medications'),
      api.listRecordData<DailyLogRecord>(token, 'daily-logs'),
      api.listRecordData<LabDocumentRecord>(token, 'lab-documents'),
    ])
      .then(([nextSessions, nextSymptoms, nextMedications, nextDailyLogs, nextDocuments]) => {
        setSessions(
          nextSessions.sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp)),
        )
        setSymptoms(nextSymptoms)
        setMedications(nextMedications)
        setDailyLogs(nextDailyLogs)
        setDocuments(nextDocuments)
        setLoadState('ready')
      })
      .catch(() => setLoadState('error'))
  }, [api, token])

  useEffect(() => {
    load()
  }, [load])

  async function clearAccountMonitoringData() {
    if (!token) return
    const confirmed = window.confirm(
      'Permanently delete all of your EndoBridge records (lab sessions, logs, symptoms, reminders and files)? This cannot be undone. Export your data first if you want a copy.',
    )

    if (!confirmed) return

    setDeleteError(false)
    try {
      await api.deleteMonitoringData(token, 'all')
    } catch {
      setDeleteError(true)
      return
    }
    setSessions([])
    setSymptoms([])
    setMedications([])
    setDailyLogs([])
    setDocuments([])
    setPage(0)
    notifyRecordsChanged()
  }

  const pageCount = Math.max(1, Math.ceil(sessions.length / SESSIONS_PER_PAGE))
  const currentPage = Math.min(page, pageCount - 1)
  const visibleSessions = sessions.slice(currentPage * SESSIONS_PER_PAGE, (currentPage + 1) * SESSIONS_PER_PAGE)

  return (
    <section className="space-y-6">
      {loadState === 'error' ? (
        <Notice tone="error">
          <p>Your history could not be loaded. Check your connection.</p>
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
      ) : null}

      <LabTrendsPanel sessions={sessions} />

      <Panel
        action={
          <div className="flex flex-wrap gap-2">
            <SecondaryButton
              onClick={() =>
                exportJson({
                  exportedAt: new Date().toISOString(),
                  sessions,
                  symptoms,
                  medications,
                  dailyLogs,
                  documents: documents.map((document) => ({
                    documentId: document.documentId,
                    fileName: document.fileName,
                    fileType: document.fileType,
                    fileSize: document.fileSize,
                    uploadedAt: document.uploadedAt,
                    extractionStatus: document.extractionStatus,
                  })),
                })
              }
            >
              <Download size={18} />
              Export account data
            </SecondaryButton>
            <SecondaryButton onClick={clearAccountMonitoringData}>
              <Trash2 size={18} />
              Delete account records
            </SecondaryButton>
          </div>
        }
        description={
          loadState === 'ready'
            ? `${countLabel(sessions.length, 'lab session')}, ${countLabel(symptoms.length, 'symptom entry', 'symptom entries')}, ${countLabel(
                medications.length,
                'medication reminder',
              )}, ${countLabel(dailyLogs.length, 'daily log')} and ${countLabel(documents.length, 'lab result file')} saved to your account.`
            : 'Loading your records…'
        }
        title="Lab sessions"
      >
        {deleteError ? (
          <Notice className="mb-4" tone="error">
            Your records could not be deleted. Nothing was removed. Check your connection and try again.
          </Notice>
        ) : null}
        {loadState === 'ready' && sessions.length === 0 ? (
          <EmptyState title="No lab sessions yet">
            <Link className="font-semibold text-indigo-700 hover:underline" to="/lab">
              Enter your first lab results
            </Link>{' '}
            to start your history and charts.
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-slate-200 rounded-[12px] border border-slate-200">
              {visibleSessions.map((session) => {
                const flagged = Object.values(session.biomarkers)
                  .filter((entry) => entry?.isFlagged)
                  .map((entry) => biomarkerLabel(entry!.key as BiomarkerKey))
                const markerCount = Object.values(session.biomarkers).filter(Boolean).length
                const activeSymptomCount = symptoms.filter(
                  (symptom) => symptom.sessionId === session.sessionId && symptom.severity !== 'none',
                ).length

                return (
                  <li key={session.sessionId}>
                    <Link
                      className="flex items-center gap-3 p-3 transition hover:bg-slate-50 focus:outline-none focus-visible:bg-slate-50 focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-indigo-100 sm:p-4"
                      to={`/history/${session.sessionId}`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-slate-950">
                          {new Date(session.timestamp).toLocaleDateString(undefined, {
                            year: 'numeric',
                            month: 'long',
                            day: 'numeric',
                          })}
                        </p>
                        <p className="mt-0.5 truncate text-sm text-slate-600">
                          {countLabel(markerCount, 'value')}
                          {flagged.length > 0 ? ` · outside range: ${flagged.join(', ')}` : ' · all within range'}
                        </p>
                      </div>
                      <div className="hidden shrink-0 flex-wrap justify-end gap-2 sm:flex">
                        <StatusBadge tone={flagged.length > 0 ? 'warning' : 'success'}>
                          {flagged.length} flagged
                        </StatusBadge>
                        {activeSymptomCount > 0 ? (
                          <StatusBadge tone="neutral">{countLabel(activeSymptomCount, 'symptom')}</StatusBadge>
                        ) : null}
                      </div>
                      <ChevronRight aria-hidden="true" className="shrink-0 text-slate-400" size={18} />
                      <span className="sr-only">View details</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
            <Pagination
              label="Lab session pages"
              onPageChange={setPage}
              page={currentPage}
              pageCount={pageCount}
              summary={
                sessions.length > 0
                  ? `Showing ${currentPage * SESSIONS_PER_PAGE + 1}–${Math.min(sessions.length, (currentPage + 1) * SESSIONS_PER_PAGE)} of ${sessions.length}, newest first`
                  : undefined
              }
            />
          </>
        )}
      </Panel>
    </section>
  )
}
