import { formatDosage } from '../config/medications'
import type { MedicationRecord } from '../types/session'

export type AlertMode = 'push' | 'in-app'

export const alertModeChangedEvent = 'endobridge:alert-mode-changed'

/** Current alert mode without prompting the user. */
export function currentAlertMode(): AlertMode {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'in-app'
  return Notification.permission === 'granted' ? 'push' : 'in-app'
}

export function registerReminderServiceWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Without a service worker, desktop browsers can still use `new Notification`.
  })
}

export class NotificationService {
  mode: AlertMode = currentAlertMode()

  async init() {
    if (!('Notification' in window)) {
      this.mode = 'in-app'
      return this.mode
    }

    const permission =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission
    this.mode = permission === 'granted' ? 'push' : 'in-app'
    window.dispatchEvent(new Event(alertModeChangedEvent))
    return this.mode
  }

  /**
   * Shows a system notification. Returns false when the browser blocked it, so
   * the caller can rely on the in-app banner instead.
   */
  async sendReminder(medication: MedicationRecord) {
    if (currentAlertMode() !== 'push') return false
    const title = `Medication reminder: ${medication.name}`
    const options: NotificationOptions = {
      body: `${formatDosage(medication)} scheduled for ${medication.scheduleTime}`,
      tag: `med-${medication.medId}`,
      icon: '/favicon.svg',
    }

    try {
      const registration = await navigator.serviceWorker?.getRegistration()
      if (registration) {
        await registration.showNotification(title, options)
        return true
      }
    } catch {
      // fall through to the page-level API
    }

    try {
      new Notification(title, options)
      return true
    } catch {
      return false
    }
  }
}

/* ------------------------------------------------------------------ */
/* Web Push (reminders while EndoBridge is closed)                    */
/* ------------------------------------------------------------------ */

export type PushSupport = 'supported' | 'unsupported' | 'blocked'

export function pushSupport(): PushSupport {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return 'unsupported'
  }
  return Notification.permission === 'denied' ? 'blocked' : 'supported'
}

function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4)
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  return Uint8Array.from(raw, (character) => character.charCodeAt(0))
}

export function describeDevice(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser'
  const platform = /Android/.test(userAgent)
    ? 'Android'
    : /iPhone|iPad/.test(userAgent)
      ? 'iOS'
      : /Windows/.test(userAgent)
        ? 'Windows'
        : /Mac OS X/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : ''
  return platform ? `${browser} on ${platform}` : browser
}

async function readyRegistration() {
  registerReminderServiceWorker()
  return navigator.serviceWorker.ready
}

/** The push subscription for this browser, if there is one. */
export async function currentPushSubscription() {
  if (pushSupport() === 'unsupported') return null
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

/**
 * Asks for notification permission (if needed) and subscribes this browser to
 * push with the server's public key. Throws with a user-facing message.
 */
export async function subscribeToPush(publicKey: string) {
  if (pushSupport() === 'unsupported') {
    throw new Error('This browser does not support notifications while EndoBridge is closed.')
  }
  const permission =
    Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  window.dispatchEvent(new Event(alertModeChangedEvent))
  if (permission !== 'granted') {
    throw new Error('Notifications are blocked for this site. Allow them in your browser settings, then try again.')
  }
  const registration = await readyRegistration()
  const applicationServerKey = urlBase64ToUint8Array(publicKey)
  const existing = await registration.pushManager.getSubscription()
  if (existing) {
    const existingKey = existing.options.applicationServerKey
    const sameKey =
      existingKey !== null &&
      existingKey.byteLength === applicationServerKey.byteLength &&
      new Uint8Array(existingKey).every((byte, index) => byte === applicationServerKey[index])
    if (sameKey) return existing
    // The server's key changed, so the old subscription can no longer be used.
    await existing.unsubscribe().catch(() => false)
  }
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
}

export async function unsubscribeFromPush() {
  const subscription = await currentPushSubscription()
  if (!subscription) return null
  const endpoint = subscription.endpoint
  await subscription.unsubscribe().catch(() => false)
  return endpoint
}

/**
 * Keeps this browser's push subscription usable without the user doing
 * anything. Runs when the app opens: if this browser was subscribed and device
 * notifications are on, it re-subscribes when the server key changed and saves
 * the subscription again, so a device the server dropped is restored.
 * Never prompts for permission and never subscribes a browser that was not.
 */
export async function resyncPushSubscription(
  publicKey: string | null,
  pushOn: boolean,
  save: (subscription: PushSubscriptionJSON & { deviceLabel: string }) => Promise<unknown>,
) {
  if (!publicKey || !pushOn || pushSupport() !== 'supported' || Notification.permission !== 'granted') return false
  if (!(await currentPushSubscription())) return false
  const subscription = await subscribeToPush(publicKey)
  await save({ ...subscription.toJSON(), deviceLabel: describeDevice() })
  return true
}
