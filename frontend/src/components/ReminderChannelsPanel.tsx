import { BellRing, MonitorSmartphone, RefreshCw, Send } from 'lucide-react'
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import { useAuth } from '../context/auth'
import {
  BackendApiError,
  type ReminderDelivery,
  type ReminderSettingsResponse,
} from '../services/backendApiService'
import {
  currentPushSubscription,
  describeDevice,
  pushSupport,
  subscribeToPush,
  unsubscribeFromPush,
} from '../services/notificationService'
import { Notice, Panel, SecondaryButton, StatusBadge, Switch } from './ui'

type Feedback = { tone: 'success' | 'error' | 'info' | 'warning'; text: string } | null

/** Deliveries recorded by older versions may name a channel that no longer exists. */
const channelName = (channel: string) => (channel === 'push' ? 'Device notification' : 'Reminder')

function deliveryTone(status: ReminderDelivery['status']) {
  return status === 'sent' ? 'success' : status === 'failed' ? 'danger' : 'neutral'
}

function errorText(error: unknown, fallback: string) {
  if (error instanceof BackendApiError && error.status === 429) return 'Too many attempts. Wait a few minutes and try again.'
  if (error instanceof Error && error.message && !(error instanceof BackendApiError)) return error.message
  return fallback
}

/**
 * Where medication reminders are delivered. In-app banners need an open tab;
 * device notifications (Web Push) are sent by the server, so they arrive while
 * EndoBridge is closed.
 */
export function ReminderChannelsPanel() {
  const { api, token } = useAuth()
  const [state, setState] = useState<ReminderSettingsResponse | null>(null)
  const [deliveries, setDeliveries] = useState<ReminderDelivery[]>([])
  const [loadError, setLoadError] = useState(false)
  const [thisDeviceSubscribed, setThisDeviceSubscribed] = useState(false)
  const [busy, setBusy] = useState<null | 'push' | 'privacy' | 'test'>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const support = pushSupport()
  const ids = { push: useId(), pushHint: useId(), privacy: useId(), privacyHint: useId() }

  const load = useCallback(async () => {
    if (!token) return
    setLoadError(false)
    try {
      const [settings, history, subscription] = await Promise.all([
        api.getReminderSettings(token),
        api.listReminderDeliveries(token),
        currentPushSubscription().catch(() => null),
      ])
      setState(settings)
      setDeliveries(history.deliveries)
      setThisDeviceSubscribed(Boolean(subscription && settings.settings.push && settings.devices.length > 0))
    } catch {
      setLoadError(true)
    }
  }, [api, token])

  useEffect(() => {
    // Load once the signed-in user is known.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  async function saveSettings(next: Partial<ReminderSettingsResponse['settings']>) {
    if (!token || !state) return null
    const merged = { ...state.settings, ...next }
    const { settings } = await api.saveReminderSettings(token, {
      push: merged.push,
      includeMedicationName: merged.includeMedicationName,
    })
    setState((current) => (current ? { ...current, settings } : current))
    return settings
  }

  async function togglePush(next: boolean) {
    if (!token || !state) return
    setBusy('push')
    setFeedback(null)
    try {
      if (next) {
        if (!state.pushPublicKey) throw new Error('Device notifications are not set up on this server yet.')
        const subscription = await subscribeToPush(state.pushPublicKey)
        await api.savePushSubscription(token, { ...subscription.toJSON(), deviceLabel: describeDevice() })
        await saveSettings({ push: true })
        setThisDeviceSubscribed(true)
        setFeedback({ tone: 'success', text: 'Notifications are on for this device. Send a test to check they arrive.' })
      } else {
        const endpoint = await unsubscribeFromPush()
        if (endpoint) await api.removePushSubscription(token, endpoint)
        const remaining = (await api.getReminderSettings(token)).devices.length
        await saveSettings({ push: remaining > 0 })
        setThisDeviceSubscribed(false)
        setFeedback({
          tone: 'info',
          text:
            remaining > 0
              ? `Notifications are off for this device. ${remaining} other device${remaining === 1 ? ' still gets' : 's still get'} them.`
              : 'Device notifications are off.',
        })
      }
      await load()
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, 'Notifications could not be changed. Check your connection and try again.') })
    } finally {
      setBusy(null)
    }
  }

  async function toggleMedicationName(next: boolean) {
    setBusy('privacy')
    setFeedback(null)
    try {
      await saveSettings({ includeMedicationName: next })
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, 'That setting could not be saved. Check your connection and try again.') })
    } finally {
      setBusy(null)
    }
  }

  async function sendTest() {
    if (!token) return
    setBusy('test')
    setFeedback(null)
    try {
      const result = await api.sendTestReminder(token)
      if (result.channels.length === 0) {
        setFeedback({ tone: 'warning', text: 'Turn on notifications on this device first, then send a test.' })
      } else {
        const lines = result.channels.map((channel) => {
          const outcome = result.results[channel]
          return `${channelName(channel)}: ${outcome?.status === 'sent' ? 'sent' : outcome?.status === 'failed' ? 'failed' : 'not sent'}. ${outcome?.detail ?? ''}`
        })
        const anyFailed = result.channels.some((channel) => result.results[channel]?.status !== 'sent')
        setFeedback({ tone: anyFailed ? 'warning' : 'success', text: lines.join(' ') })
      }
      const history = await api.listReminderDeliveries(token)
      setDeliveries(history.deliveries)
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, 'The test could not be sent. Check your connection and try again.') })
    } finally {
      setBusy(null)
    }
  }

  const settings = state?.settings
  const pushUnavailableReason =
    support === 'unsupported'
      ? 'This browser cannot receive notifications while EndoBridge is closed. On iPhone, add EndoBridge to your Home Screen first.'
      : support === 'blocked'
        ? 'Notifications are blocked for this site. Allow them in your browser settings to turn this on.'
        : state && !state.available.push
          ? 'Not set up on this server yet.'
          : null
  const otherDevices = Math.max(0, (state?.devices.length ?? 0) - (thisDeviceSubscribed ? 1 : 0))

  return (
    <Panel
      description="In-app banners only appear while EndoBridge is open. Turn on notifications to get reminders when it is closed."
      title="How you get reminders"
    >
      {loadError ? (
        <Notice tone="error">
          <p>Reminder settings could not be loaded.</p>
          <button className="mt-1 inline-flex items-center gap-1 font-semibold underline" onClick={() => void load()} type="button">
            <RefreshCw aria-hidden="true" size={14} /> Try again
          </button>
        </Notice>
      ) : !settings ? (
        <p className="text-sm text-slate-500">Loading reminder settings…</p>
      ) : (
        <>
          <ul className="divide-y divide-slate-200 rounded-[12px] border border-slate-200">
            <ChannelRow
              description="A banner with Mark taken and Dismiss, on any EndoBridge page that is open."
              icon={<BellRing size={18} />}
              title="In the app"
              titleId={undefined}
            >
              <StatusBadge tone="success">Always on</StatusBadge>
            </ChannelRow>
            <ChannelRow
              description={
                pushUnavailableReason ??
                `Arrives on this ${/Android|iPhone|iPad/.test(navigator.userAgent) ? 'phone' : 'computer'} even when EndoBridge is closed. Turn it on for each device you use.${
                  otherDevices > 0 ? ` On for ${otherDevices} other device${otherDevices === 1 ? '' : 's'}.` : ''
                }`
              }
              descriptionId={ids.pushHint}
              icon={<MonitorSmartphone size={18} />}
              title="Notifications on this device"
              titleId={ids.push}
            >
              <Switch
                checked={thisDeviceSubscribed}
                describedBy={ids.pushHint}
                disabled={busy !== null || (Boolean(pushUnavailableReason) && !thisDeviceSubscribed)}
                labelledBy={ids.push}
                onChange={(next) => void togglePush(next)}
              />
            </ChannelRow>
          </ul>

          <div className="mt-4 flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-slate-900" id={ids.privacy}>
                Show the medication name in notifications
              </p>
              <p className="text-sm leading-6 text-slate-600" id={ids.privacyHint}>
                Off by default, so a lock screen only says a reminder is due.
              </p>
            </div>
            <Switch
              checked={settings.includeMedicationName}
              describedBy={ids.privacyHint}
              disabled={busy !== null}
              labelledBy={ids.privacy}
              onChange={(next) => void toggleMedicationName(next)}
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <SecondaryButton disabled={busy !== null} onClick={() => void sendTest()}>
              <Send aria-hidden="true" size={17} />
              {busy === 'test' ? 'Sending…' : 'Send a test reminder'}
            </SecondaryButton>
          </div>

          <div aria-live="polite">{feedback ? <Notice className="mt-4" tone={feedback.tone}>{feedback.text}</Notice> : null}</div>

          <details className="mt-5 group">
            <summary className="cursor-pointer text-sm font-semibold text-slate-800">
              Recent deliveries{deliveries.length ? ` (${deliveries.length})` : ''}
            </summary>
            {deliveries.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">Nothing sent yet. Notifications sent to your devices will be listed here.</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100">
                {deliveries.slice(0, 8).map((delivery) => (
                  <li className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:justify-between" key={delivery.deliveryId}>
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">
                        {channelName(delivery.channel)}
                        {delivery.test ? ' (test)' : ''} · {new Date(delivery.updatedAt).toLocaleString()}
                      </p>
                      <p className="text-slate-600">{delivery.detail}</p>
                    </div>
                    <StatusBadge tone={deliveryTone(delivery.status)}>
                      {delivery.status === 'sent' ? 'Sent' : delivery.status === 'failed' ? `Failed (${delivery.attempts} tries)` : 'Not sent'}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </>
      )}
    </Panel>
  )
}

function ChannelRow({
  icon,
  title,
  titleId,
  description,
  descriptionId,
  children,
}: {
  icon: ReactNode
  title: string
  titleId: string | undefined
  description: string
  descriptionId?: string
  children: ReactNode
}) {
  return (
    <li className="flex items-start gap-3 p-3 sm:p-4">
      <span aria-hidden="true" className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-slate-950" id={titleId}>
          {title}
        </p>
        <p className="text-sm leading-6 text-slate-600" id={descriptionId}>
          {description}
        </p>
      </div>
      <div className="shrink-0 pt-1">{children}</div>
    </li>
  )
}
