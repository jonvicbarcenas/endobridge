import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import type { AccountScopedRecord, MonitoringCollection } from './records.js'
import { PushDeliveryError, generateVapidKeys, sendWebPush, type FetchLike, type PushTarget, type VapidKeys } from './webPush.js'
import { MonitoringValidationError } from './monitoringSchemas.js'

/**
 * Reminders outside the open tab.
 *
 * The browser only runs EndoBridge's in-app checker while a tab is open. This
 * module lets the server deliver due medication reminders through Web Push
 * (works with the tab closed, and on Android with the browser closed). A
 * scheduler calls dispatchDueReminders() every minute: a timer in the
 * local server, or POST /api/reminders/dispatch with CRON_SECRET in production.
 */

export type ReminderChannel = 'push'

export interface ReminderSettings {
  settingsId: 'reminder-settings'
  push: boolean
  /** Off by default so a lock screen preview does not reveal what the medication is. */
  includeMedicationName: boolean
  updatedAt: string
}

export interface StoredPushSubscription extends PushTarget {
  subscriptionId: string
  createdAt: string
  /** Short device label for the settings list, e.g. "Chrome on Android". */
  deviceLabel: string
}

export type DeliveryStatus = 'sent' | 'failed' | 'skipped'

export interface ReminderDelivery {
  deliveryId: string
  medId: string
  dueAt: string
  channel: ReminderChannel
  status: DeliveryStatus
  attempts: number
  detail: string
  updatedAt: string
  test?: boolean
}

export const SETTINGS_ID = 'reminder-settings'
export const MAX_ATTEMPTS = 3
/** Reminders more than this far overdue are not sent (for example after downtime). */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000

export const defaultReminderSettings = (): ReminderSettings => ({
  settingsId: SETTINGS_ID,
  push: false,
  includeMedicationName: false,
  updatedAt: new Date(0).toISOString(),
})

/* ------------------------------------------------------------------ */
/* Validation                                                         */
/* ------------------------------------------------------------------ */

const settingsInput = z
  .object({
    push: z.boolean(),
    includeMedicationName: z.boolean(),
  })
  .strict()

const base64Url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/)

const subscriptionInput = z
  .object({
    endpoint: z
      .string()
      .url()
      .max(2_000)
      .refine((value) => value.startsWith('https://'), { message: 'push endpoint must use https' }),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: base64Url.min(80).max(120), auth: base64Url.min(16).max(40) }).strict(),
    deviceLabel: z.string().trim().max(80).optional(),
  })
  .strict()

const unsubscribeInput = z.object({ endpoint: z.string().url().max(2_000) }).strict()

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new MonitoringValidationError(result.error.issues[0]?.message ?? 'invalid reminder request')
  }
  return result.data
}

export function validateReminderSettings(value: unknown) {
  return parse(settingsInput, value)
}

export function validatePushSubscription(value: unknown) {
  return parse(subscriptionInput, value)
}

export function validatePushUnsubscribe(value: unknown) {
  return parse(unsubscribeInput, value)
}

export function subscriptionIdFor(endpoint: string) {
  return `push-${createHash('sha256').update(endpoint).digest('hex').slice(0, 32)}`
}

/* ------------------------------------------------------------------ */
/* Storage                                                            */
/* ------------------------------------------------------------------ */

/** The slice of the protected database the reminder code needs. */
export interface ReminderStore {
  list(collection: MonitoringCollection, userId: string): Promise<AccountScopedRecord[]>
  listAcrossUsers(collection: MonitoringCollection): Promise<AccountScopedRecord[]>
  create(collection: MonitoringCollection, userId: string, data: unknown): Promise<AccountScopedRecord>
  deleteRecord(collection: MonitoringCollection, userId: string, id: string): Promise<{ id: string; deleted: true }>
}

/** Known fields only: settings saved by older versions may carry extra keys. */
function settingsFrom(data: unknown): ReminderSettings {
  const stored = (data ?? {}) as Partial<ReminderSettings>
  const defaults = defaultReminderSettings()
  return {
    settingsId: SETTINGS_ID,
    push: typeof stored.push === 'boolean' ? stored.push : defaults.push,
    includeMedicationName:
      typeof stored.includeMedicationName === 'boolean' ? stored.includeMedicationName : defaults.includeMedicationName,
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : defaults.updatedAt,
  }
}

export async function readSettings(store: ReminderStore, userId: string): Promise<ReminderSettings> {
  const record = (await store.list('notificationSettings', userId)).find((entry) => entry.id === SETTINGS_ID)
  return record ? settingsFrom(record.data) : defaultReminderSettings()
}

export async function saveSettings(store: ReminderStore, userId: string, input: unknown) {
  const settings: ReminderSettings = {
    ...validateReminderSettings(input),
    settingsId: SETTINGS_ID,
    updatedAt: new Date().toISOString(),
  }
  await store.create('notificationSettings', userId, settings)
  return settings
}

export async function listSubscriptions(store: ReminderStore, userId: string) {
  return (await store.list('pushSubscriptions', userId)).map((record) => record.data as StoredPushSubscription)
}

export async function saveSubscription(store: ReminderStore, userId: string, input: unknown) {
  const parsed = validatePushSubscription(input)
  const subscription: StoredPushSubscription = {
    subscriptionId: subscriptionIdFor(parsed.endpoint),
    endpoint: parsed.endpoint,
    keys: parsed.keys,
    deviceLabel: parsed.deviceLabel || 'This browser',
    createdAt: new Date().toISOString(),
  }
  await store.create('pushSubscriptions', userId, subscription)
  return subscription
}

export async function removeSubscription(store: ReminderStore, userId: string, input: unknown) {
  const { endpoint } = validatePushUnsubscribe(input)
  try {
    await store.deleteRecord('pushSubscriptions', userId, subscriptionIdFor(endpoint))
  } catch {
    // Already gone.
  }
  return { removed: true as const }
}

export async function listDeliveries(store: ReminderStore, userId: string, limit = 20) {
  return (await store.list('reminderDeliveries', userId))
    .map((record) => record.data as ReminderDelivery)
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, limit)
}

/* ------------------------------------------------------------------ */
/* Transports                                                         */
/* ------------------------------------------------------------------ */

export interface ReminderMessage {
  title: string
  body: string
  tag: string
  url: string
}

export interface ReminderTransports {
  /** Null when push is not configured on this server. */
  push: ((target: PushTarget, message: ReminderMessage) => Promise<void>) | null
  pushPublicKey: string | null
}

let devVapidKeys: VapidKeys | null = null

/**
 * Local development key pair, kept in a git-ignored file so it survives server
 * restarts. Browsers subscribe with the server's public key; a new key on every
 * restart would silently break every device that turned notifications on.
 */
function loadDevVapidKeys(env: NodeJS.ProcessEnv, subject: string): VapidKeys {
  const file = env.ENDOBRIDGE_DEV_VAPID_PATH
    ? resolve(env.ENDOBRIDGE_DEV_VAPID_PATH)
    : resolve(process.cwd(), 'backend', 'data', 'dev-vapid-keys.json')
  const persist = !env.VITEST || Boolean(env.ENDOBRIDGE_DEV_VAPID_PATH)
  if (persist && existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as Partial<VapidKeys>
      if (stored.publicKey && stored.privateKey) return { publicKey: stored.publicKey, privateKey: stored.privateKey, subject }
    } catch {
      // Unreadable file: make a new pair below.
    }
  }
  const keys = generateVapidKeys()
  if (persist) {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 })
    } catch {
      console.warn('[reminders] could not save the development push key; devices must turn notifications on again after a restart')
    }
  }
  return { ...keys, subject }
}

function vapidKeysFromEnv(env: NodeJS.ProcessEnv): VapidKeys | null {
  const subject = env.VAPID_SUBJECT || 'mailto:reminders@endobridge.invalid'
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject }
  }
  const isProduction = env.NODE_ENV === 'production' || Boolean(env.VERCEL)
  if (isProduction) return null
  // Local development: a stored key pair so push can be tried without setup.
  devVapidKeys ??= loadDevVapidKeys(env, subject)
  return devVapidKeys
}

export function createTransports(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): ReminderTransports {
  const vapid = vapidKeysFromEnv(env)
  return {
    pushPublicKey: vapid?.publicKey ?? null,
    push: vapid
      ? (target, message) => sendWebPush(target, message, vapid, fetchImpl as unknown as FetchLike)
      : null,
  }
}

/* ------------------------------------------------------------------ */
/* Dispatch                                                           */
/* ------------------------------------------------------------------ */

interface DueMedication {
  medId: string
  name: string
  dosage: string
  scheduleTime: string
  frequency?: string
  nextReminderAt: string
  /** The occurrence being reminded about: nextReminderAt rolled forward to the latest one not after now. */
  dueAt: string
}

export function reminderMessage(medication: Pick<DueMedication, 'medId' | 'name' | 'dosage' | 'scheduleTime'>, includeName: boolean): ReminderMessage {
  return includeName
    ? {
        title: `Medication reminder: ${medication.name}`,
        body: `${medication.dosage} scheduled for ${medication.scheduleTime}.`,
        tag: `med-${medication.medId}`,
        url: '/medications',
      }
    : {
        title: 'EndoBridge reminder',
        body: `A medication you added is scheduled for ${medication.scheduleTime}.`,
        tag: `med-${medication.medId}`,
        url: '/medications',
      }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The latest scheduled occurrence at or before `now`. The stored
 * nextReminderAt only moves forward when the user marks a dose taken or
 * dismisses it in the app, so while EndoBridge is closed the server works out
 * today's (or this week's) occurrence itself from the stored one.
 */
export function currentOccurrence(nextReminderAt: string, frequency: string | undefined, now: number): number | null {
  const first = Date.parse(nextReminderAt)
  if (!Number.isFinite(first) || first > now) return null
  const period = frequency === 'daily' ? DAY_MS : frequency === 'weekly' ? 7 * DAY_MS : null
  if (!period) return first
  return first + Math.floor((now - first) / period) * period
}

export function dueMedications(records: AccountScopedRecord[], now: number): DueMedication[] {
  const due: DueMedication[] = []
  for (const record of records) {
    const medication = record.data as Partial<DueMedication> & { isActive?: boolean }
    if (!medication?.isActive || !medication.medId || !medication.nextReminderAt) continue
    const occurrence = currentOccurrence(medication.nextReminderAt, medication.frequency, now)
    if (occurrence === null || now - occurrence > STALE_AFTER_MS) continue
    due.push({ ...(medication as DueMedication), dueAt: new Date(occurrence).toISOString() })
  }
  return due
}

export const deliveryIdFor = (medId: string, dueAt: string, channel: ReminderChannel) => `${channel}|${medId}|${dueAt}`

interface ChannelResult {
  status: DeliveryStatus
  detail: string
}

async function deliverPush(
  store: ReminderStore,
  transports: ReminderTransports,
  userId: string,
  message: ReminderMessage,
): Promise<ChannelResult> {
  if (!transports.push) return { status: 'skipped', detail: 'Push is not set up on this server.' }
  const subscriptions = await listSubscriptions(store, userId)
  if (subscriptions.length === 0) return { status: 'skipped', detail: 'No device has notifications turned on.' }

  let delivered = 0
  const errors: string[] = []
  for (const subscription of subscriptions) {
    try {
      await transports.push(subscription, message)
      delivered += 1
    } catch (error) {
      if (error instanceof PushDeliveryError && error.expired) {
        await store.deleteRecord('pushSubscriptions', userId, subscription.subscriptionId).catch(() => undefined)
        errors.push(
          `${subscription.deviceLabel}: ${error.statusCode === 401 || error.statusCode === 403 ? 'subscribed with an old server key' : 'device unsubscribed'}, removed`,
        )
      } else {
        errors.push(`${subscription.deviceLabel}: ${error instanceof Error ? error.message : 'failed'}`)
      }
    }
  }
  if (delivered > 0) {
    return { status: 'sent', detail: `Sent to ${delivered} device${delivered === 1 ? '' : 's'}.${errors.length ? ` ${errors.join('; ')}` : ''}` }
  }
  return { status: 'failed', detail: errors.join('; ') || 'Push failed.' }
}

export interface DispatchSummary {
  usersChecked: number
  attempted: number
  sent: number
  failed: number
  skipped: number
}

/**
 * Sends every due reminder once per channel. A delivery that failed is retried
 * on later runs, up to MAX_ATTEMPTS. Deliveries are keyed by medication, due
 * time and channel, so overlapping or repeated runs do not send duplicates.
 */
export async function dispatchDueReminders(
  store: ReminderStore,
  transports: ReminderTransports,
  now = Date.now(),
): Promise<DispatchSummary> {
  const summary: DispatchSummary = { usersChecked: 0, attempted: 0, sent: 0, failed: 0, skipped: 0 }
  const settingsRecords = await store.listAcrossUsers('notificationSettings')

  for (const record of settingsRecords) {
    const settings = settingsFrom(record.data)
    const channels = (['push'] as const).filter((channel) => settings[channel])
    if (channels.length === 0) continue
    summary.usersChecked += 1

    const due = dueMedications(await store.list('medications', record.userId), now)
    if (due.length === 0) continue
    const previous = new Map(
      (await store.list('reminderDeliveries', record.userId)).map((entry) => [entry.id, entry.data as ReminderDelivery]),
    )

    for (const medication of due) {
      const message = reminderMessage(medication, settings.includeMedicationName)
      for (const channel of channels) {
        const deliveryId = deliveryIdFor(medication.medId, medication.dueAt, channel)
        const existing = previous.get(deliveryId)
        if (existing && (existing.status !== 'failed' || existing.attempts >= MAX_ATTEMPTS)) continue

        summary.attempted += 1
        const result = await deliverPush(store, transports, record.userId, message)
        summary[result.status] += 1
        const delivery: ReminderDelivery = {
          deliveryId,
          medId: medication.medId,
          dueAt: medication.dueAt,
          channel,
          status: result.status,
          attempts: (existing?.attempts ?? 0) + 1,
          detail:
            result.status === 'failed' && (existing?.attempts ?? 0) + 1 >= MAX_ATTEMPTS
              ? `${result.detail} Gave up after ${MAX_ATTEMPTS} attempts.`
              : result.detail,
          updatedAt: new Date(now).toISOString(),
        }
        await store.create('reminderDeliveries', record.userId, delivery)
      }
    }
  }
  return summary
}

/** Sends a test reminder through each enabled channel and records the result. */
export async function sendTestReminder(store: ReminderStore, transports: ReminderTransports, userId: string) {
  const settings = await readSettings(store, userId)
  const channels = (['push'] as const).filter((channel) => settings[channel])
  const message: ReminderMessage = {
    title: 'EndoBridge test reminder',
    body: 'Reminders will arrive like this when a medication is due.',
    tag: 'endobridge-test',
    url: '/medications',
  }
  const results: Record<string, ChannelResult> = {}
  const now = new Date().toISOString()
  for (const channel of channels) {
    const result = await deliverPush(store, transports, userId, message)
    results[channel] = result
    await store.create('reminderDeliveries', userId, {
      deliveryId: deliveryIdFor('test', now, channel),
      medId: 'test',
      dueAt: now,
      channel,
      status: result.status,
      attempts: 1,
      detail: result.detail,
      updatedAt: now,
      test: true,
    } satisfies ReminderDelivery)
  }
  return { channels, results }
}

/** Runs the dispatcher on an interval in a long-lived server. Overlapping runs are skipped. */
export function startReminderScheduler(store: ReminderStore, transports: ReminderTransports, intervalMs = 60_000) {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const summary = await dispatchDueReminders(store, transports)
      if (summary.attempted > 0) console.log('[reminders]', summary)
    } catch (error) {
      console.error('[reminders] dispatch failed', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(tick, intervalMs)
  timer.unref?.()
  void tick()
  return () => clearInterval(timer)
}
