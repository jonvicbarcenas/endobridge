import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDecipheriv, createECDH, createHmac, createVerify, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { AccountScopedRecord, MonitoringCollection } from './records'
import {
  MAX_ATTEMPTS,
  createTransports,
  currentOccurrence,
  dispatchDueReminders,
  readSettings,
  reminderMessage,
  saveSettings,
  saveSubscription,
  sendTestReminder,
  type ReminderStore,
  type ReminderTransports,
} from './reminders'
import { PushDeliveryError, base64UrlEncode, encryptPushPayload, generateVapidKeys, sendWebPush, vapidAuthorization } from './webPush'
import { MonitoringValidationError } from './monitoringSchemas'
import { dataRecordId } from './protectedDatabase'

/** In-memory stand-in for the protected database. */
function memoryStore(): ReminderStore & {
  data: Map<MonitoringCollection, AccountScopedRecord[]>
} {
  const data = new Map<MonitoringCollection, AccountScopedRecord[]>()
  const idOf = (value: Record<string, unknown>) => dataRecordId(value)
  return {
    data,
    async list(collection, userId) {
      return (data.get(collection) ?? []).filter((record) => record.userId === userId)
    },
    async listAcrossUsers(collection) {
      return [...(data.get(collection) ?? [])]
    },
    async create(collection, userId, value) {
      const id = idOf(value as Record<string, unknown>)
      const record = { id, userId, createdAt: new Date().toISOString(), data: value }
      data.set(collection, [record, ...(data.get(collection) ?? []).filter((entry) => !(entry.userId === userId && entry.id === id))])
      return record
    },
    async deleteRecord(collection, userId, id) {
      const before = data.get(collection) ?? []
      const after = before.filter((entry) => !(entry.userId === userId && entry.id === id))
      if (after.length === before.length) throw new Error('record not found')
      data.set(collection, after)
      return { id, deleted: true as const }
    },
  }
}

const now = Date.parse('2026-12-06T08:00:30Z')

function medication(overrides: Record<string, unknown> = {}) {
  return {
    medId: 'med-1',
    name: 'Metformin',
    dosage: '500 mg',
    scheduleTime: '08:00',
    frequency: 'daily',
    createdAt: '2026-12-01T00:00:00Z',
    nextReminderAt: '2026-12-06T08:00:00.000Z',
    isActive: true,
    ...overrides,
  }
}

function subscriptionKeys() {
  const browser = createECDH('prime256v1')
  browser.generateKeys()
  return { browser, keys: { p256dh: base64UrlEncode(browser.getPublicKey()), auth: base64UrlEncode(randomBytes(16)) } }
}

async function setup(settings = { push: true, includeMedicationName: false }) {
  const store = memoryStore()
  await saveSettings(store, 'user-1', settings)
  await store.create('medications', 'user-1', medication())
  await saveSubscription(store, 'user-1', {
    endpoint: 'https://push.example.com/send/abc',
    keys: subscriptionKeys().keys,
    deviceLabel: 'Chrome on Android',
  })
  const transports: ReminderTransports = {
    pushPublicKey: 'key',
    push: vi.fn().mockResolvedValue(undefined),
  }
  return { store, transports }
}

async function deliveries(store: ReturnType<typeof memoryStore>) {
  return (await store.list('reminderDeliveries', 'user-1')).map((record) => record.data as { channel: string; status: string; attempts: number; detail: string })
}

describe('reminder dispatch', () => {
  it('sends a due reminder once and does not repeat it', async () => {
    const { store, transports } = await setup()
    const first = await dispatchDueReminders(store, transports, now)
    expect(first).toMatchObject({ usersChecked: 1, attempted: 1, sent: 1, failed: 0 })
    expect(transports.push).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://push.example.com/send/abc' }),
      expect.objectContaining({ tag: 'med-med-1' }),
    )

    const second = await dispatchDueReminders(store, transports, now + 60_000)
    expect(second.attempted).toBe(0)
    expect(transports.push).toHaveBeenCalledOnce()
  })

  it('keeps the medication name out of messages unless the user opts in', async () => {
    const { store, transports } = await setup()
    await dispatchDueReminders(store, transports, now)
    const message = vi.mocked(transports.push!).mock.calls[0][1]
    expect(JSON.stringify(message)).not.toContain('Metformin')
    expect(reminderMessage(medication(), true).title).toContain('Metformin')
  })

  it('skips paused, not-yet-due, as-needed and long-overdue reminders', async () => {
    const { store, transports } = await setup()
    await store.create('medications', 'user-1', medication({ medId: 'paused', isActive: false }))
    await store.create('medications', 'user-1', medication({ medId: 'later', nextReminderAt: '2026-12-06T09:00:00.000Z' }))
    await store.create('medications', 'user-1', medication({ medId: 'prn', nextReminderAt: null }))
    await store.create('medications', 'user-1', medication({ medId: 'stale', nextReminderAt: '2026-12-06T01:00:00.000Z' }))
    const summary = await dispatchDueReminders(store, transports, now)
    expect(summary.attempted).toBe(1) // only med-1
  })

  it('does nothing for users with every channel off', async () => {
    const { store, transports } = await setup({ push: false, includeMedicationName: false })
    expect(await dispatchDueReminders(store, transports, now)).toMatchObject({ usersChecked: 0, attempted: 0 })
  })

  it('records a failed delivery, retries it, and gives up after the limit', async () => {
    const { store, transports } = await setup({ push: true, includeMedicationName: false })
    transports.push = vi.fn().mockRejectedValue(new PushDeliveryError('push service responded 503', 503))

    for (let run = 0; run < MAX_ATTEMPTS + 2; run += 1) await dispatchDueReminders(store, transports, now + run * 60_000)

    expect(transports.push).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    expect(await store.list('pushSubscriptions', 'user-1')).toHaveLength(1) // a 503 does not remove the device
    const [delivery] = await deliveries(store)
    expect(delivery).toMatchObject({ channel: 'push', status: 'failed', attempts: MAX_ATTEMPTS })
    expect(delivery.detail).toMatch(/Gave up after 3 attempts/)
  })

  it('succeeds on a retry after a temporary failure', async () => {
    const { store, transports } = await setup({ push: true, includeMedicationName: false })
    transports.push = vi.fn().mockRejectedValueOnce(new PushDeliveryError('network error: timeout', null)).mockResolvedValue(undefined)
    await dispatchDueReminders(store, transports, now)
    await dispatchDueReminders(store, transports, now + 60_000)
    const [delivery] = await deliveries(store)
    expect(delivery).toMatchObject({ status: 'sent', attempts: 2 })
  })

  it('removes a device whose push subscription has expired (410)', async () => {
    const { store, transports } = await setup({ push: true, includeMedicationName: false })
    transports.push = vi.fn().mockRejectedValue(new PushDeliveryError('push service responded 410', 410))
    await dispatchDueReminders(store, transports, now)
    expect(await store.list('pushSubscriptions', 'user-1')).toHaveLength(0)
    const [delivery] = await deliveries(store)
    expect(delivery.status).toBe('failed')
    expect(delivery.detail).toMatch(/removed/)
  })

  it('keeps reminding on later days while the app stays closed', async () => {
    const { store, transports } = await setup()
    // The stored time is days old: nobody opened the app to mark doses taken.
    await store.create('medications', 'user-1', medication({ nextReminderAt: '2026-12-02T08:00:00.000Z' }))
    const today = await dispatchDueReminders(store, transports, now)
    expect(today.sent).toBe(1)
    expect(await dispatchDueReminders(store, transports, now + 60_000)).toMatchObject({ attempted: 0 })
    const tomorrow = await dispatchDueReminders(store, transports, now + 24 * 60 * 60 * 1000)
    expect(tomorrow.sent).toBe(1)
    const dueTimes = (await store.list('reminderDeliveries', 'user-1')).map((record) => (record.data as { dueAt: string }).dueAt)
    expect(dueTimes.sort()).toEqual(['2026-12-06T08:00:00.000Z', '2026-12-07T08:00:00.000Z'])
  })

  it('works out the current occurrence for daily, weekly and one-off times', () => {
    const at = (iso: string) => Date.parse(iso)
    expect(currentOccurrence('2026-12-06T09:00:00Z', 'daily', now)).toBeNull()
    expect(currentOccurrence('2026-12-01T08:00:00Z', 'daily', now)).toBe(at('2026-12-06T08:00:00Z'))
    expect(currentOccurrence('2026-12-01T07:00:00Z', 'daily', now)).toBe(at('2026-12-06T07:00:00Z'))
    expect(currentOccurrence('2026-11-29T08:00:00Z', 'weekly', now)).toBe(at('2026-12-06T08:00:00Z'))
    expect(currentOccurrence('2026-11-30T08:00:00Z', 'weekly', now)).toBe(at('2026-11-30T08:00:00Z'))
    expect(currentOccurrence('2026-12-01T08:00:00Z', 'asNeeded', now)).toBe(at('2026-12-01T08:00:00Z'))
  })

  it('removes a device subscribed with an old server key (403) so it can re-subscribe', async () => {
    const { store, transports } = await setup()
    transports.push = vi.fn().mockRejectedValue(new PushDeliveryError('push service responded 403', 403))
    await dispatchDueReminders(store, transports, now)
    expect(await store.list('pushSubscriptions', 'user-1')).toHaveLength(0)
    const [delivery] = await deliveries(store)
    expect(delivery.detail).toMatch(/old server key, removed/)
  })

  it('marks a reminder as not sent when the server or device is not set up', async () => {
    const store = memoryStore()
    await saveSettings(store, 'user-1', { push: true, includeMedicationName: false })
    await store.create('medications', 'user-1', medication())
    const summary = await dispatchDueReminders(store, { pushPublicKey: null, push: null }, now)
    expect(summary).toMatchObject({ attempted: 1, skipped: 1, sent: 0 })
  })

  it('reports a failed test send, and sends nothing when notifications are off', async () => {
    const { store, transports } = await setup()
    transports.push = vi.fn().mockRejectedValue(new PushDeliveryError('network error: offline', null))
    const result = await sendTestReminder(store, transports, 'user-1')
    expect(result.channels).toEqual(['push'])
    expect(result.results.push?.status).toBe('failed')

    await saveSettings(store, 'user-1', { push: false, includeMedicationName: false })
    expect((await sendTestReminder(store, transports, 'user-1')).channels).toEqual([])
  })

  it('ignores an email flag saved by an earlier version', async () => {
    const store = memoryStore()
    await store.create('notificationSettings', 'user-1', {
      settingsId: 'reminder-settings',
      push: false,
      email: true,
      includeMedicationName: false,
      updatedAt: '2026-12-01T00:00:00Z',
    })
    await store.create('medications', 'user-1', medication())
    const transports: ReminderTransports = { pushPublicKey: 'key', push: vi.fn() }
    expect(await dispatchDueReminders(store, transports, now)).toMatchObject({ usersChecked: 0, attempted: 0 })
    expect(await readSettings(store, 'user-1')).not.toHaveProperty('email')
  })
})

describe('reminder input validation', () => {
  it('rejects unknown or wrongly typed settings', async () => {
    const store = memoryStore()
    await expect(saveSettings(store, 'user-1', { push: 'yes', includeMedicationName: false })).rejects.toBeInstanceOf(MonitoringValidationError)
    await expect(saveSettings(store, 'user-1', { push: true, includeMedicationName: false, email: true })).rejects.toBeInstanceOf(MonitoringValidationError)
  })

  it('rejects push subscriptions that are not https or have bad keys', async () => {
    const store = memoryStore()
    const { keys } = subscriptionKeys()
    await expect(saveSubscription(store, 'user-1', { endpoint: 'http://push.example.com/x', keys })).rejects.toBeInstanceOf(MonitoringValidationError)
    await expect(saveSubscription(store, 'user-1', { endpoint: 'https://push.example.com/x', keys: { p256dh: 'short', auth: keys.auth } })).rejects.toBeInstanceOf(MonitoringValidationError)
  })
})

describe('web push encryption and VAPID', () => {
  it('produces an aes128gcm body the browser can decrypt (RFC 8291)', () => {
    const { browser, keys } = subscriptionKeys()
    const body = encryptPushPayload(Buffer.from('{"title":"hi"}'), keys)

    const salt = body.subarray(0, 16)
    const keyLength = body[20]
    const serverPublic = body.subarray(21, 21 + keyLength)
    const ciphertext = body.subarray(21 + keyLength)
    const hkdf = (saltKey: Buffer, ikm: Buffer, info: Buffer, length: number) =>
      createHmac('sha256', createHmac('sha256', saltKey).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, length)
    const shared = browser.computeSecret(serverPublic)
    const ikm = hkdf(Buffer.from(keys.auth, 'base64url'), shared, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), serverPublic]), 32)
    const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
    const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12)
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
    decipher.setAuthTag(ciphertext.subarray(-16))
    const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()])
    expect(plain.subarray(0, -1).toString()).toBe('{"title":"hi"}')
    expect(plain.at(-1)).toBe(2)
  })

  it('signs a VAPID token for the push service origin', () => {
    const vapid = { ...generateVapidKeys(), subject: 'mailto:test@example.com' }
    const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', vapid, 1_000)
    const [, token, key] = header.match(/^vapid t=([^,]+), k=(.+)$/)!
    expect(key).toBe(vapid.publicKey)
    const [h, c, signature] = token.split('.')
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'mailto:test@example.com' })
    const publicKey = Buffer.from(vapid.publicKey, 'base64url')
    const verifier = createVerify('sha256').update(`${h}.${c}`)
    const ok = verifier.verify(
      { key: { kty: 'EC', crv: 'P-256', x: base64UrlEncode(publicKey.subarray(1, 33)), y: base64UrlEncode(publicKey.subarray(33)) }, format: 'jwk', dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    )
    expect(ok).toBe(true)
  })

  it('turns push service errors into typed failures', async () => {
    const vapid = { ...generateVapidKeys(), subject: 'mailto:test@example.com' }
    const target = { endpoint: 'https://push.example.com/x', keys: subscriptionKeys().keys }
    await expect(sendWebPush(target, {}, vapid, async () => ({ ok: false, status: 410 }))).rejects.toMatchObject({ expired: true })
    await expect(sendWebPush(target, {}, vapid, async () => { throw new Error('offline') })).rejects.toMatchObject({ statusCode: null })
    await expect(sendWebPush({ ...target, endpoint: 'http://insecure' }, {}, vapid)).rejects.toBeInstanceOf(PushDeliveryError)
  })
})

describe('development push key', () => {
  it('is stored and reused, so subscriptions survive a server restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'endobridge-vapid-'))
    const file = join(dir, 'keys.json')
    try {
      vi.resetModules()
      const first = (await import('./reminders')).createTransports({ ENDOBRIDGE_DEV_VAPID_PATH: file } as NodeJS.ProcessEnv)
      vi.resetModules() // a fresh module is what a restarted server sees
      const second = (await import('./reminders')).createTransports({ ENDOBRIDGE_DEV_VAPID_PATH: file } as NodeJS.ProcessEnv)
      expect(first.pushPublicKey).toBeTruthy()
      expect(second.pushPublicKey).toBe(first.pushPublicKey)
      expect(JSON.parse(readFileSync(file, 'utf8')).publicKey).toBe(first.pushPublicKey)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses configured keys and stays off in production without them', () => {
    const keys = generateVapidKeys()
    expect(createTransports({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey } as NodeJS.ProcessEnv).pushPublicKey).toBe(keys.publicKey)
    expect(createTransports({ NODE_ENV: 'production' } as NodeJS.ProcessEnv).push).toBeNull()
  })
})
