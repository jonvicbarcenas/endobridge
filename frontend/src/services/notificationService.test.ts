// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resyncPushSubscription } from './notificationService'

const serverKey = 'BAEC' // base64url for bytes [4, 1, 2]
const serverKeyBytes = new Uint8Array([4, 1, 2])

function fakeSubscription(key: Uint8Array, endpoint: string) {
  return {
    endpoint,
    options: { applicationServerKey: key.buffer },
    unsubscribe: vi.fn().mockResolvedValue(true),
    toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  }
}

function installBrowser({ permission = 'granted', existing }: { permission?: NotificationPermission; existing: ReturnType<typeof fakeSubscription> | null }) {
  const fresh = fakeSubscription(serverKeyBytes, 'https://push.example/new')
  const pushManager = { getSubscription: vi.fn().mockResolvedValue(existing), subscribe: vi.fn().mockResolvedValue(fresh) }
  const registration = { pushManager }
  vi.stubGlobal('Notification', { permission, requestPermission: vi.fn() })
  vi.stubGlobal('PushManager', function PushManager() {})
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn().mockResolvedValue(registration), getRegistration: vi.fn().mockResolvedValue(registration), ready: Promise.resolve(registration) },
  })
  return { pushManager, fresh }
}

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('resyncPushSubscription', () => {
  it('re-subscribes with the new server key and saves the device again', async () => {
    const old = fakeSubscription(new Uint8Array([9, 9, 9]), 'https://push.example/old')
    const { pushManager } = installBrowser({ existing: old })
    const save = vi.fn().mockResolvedValue(undefined)

    expect(await resyncPushSubscription(serverKey, true, save)).toBe(true)
    expect(old.unsubscribe).toHaveBeenCalled()
    expect(pushManager.subscribe).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push.example/new' }))
  })

  it('keeps a current subscription and saves it, restoring a device the server dropped', async () => {
    const current = fakeSubscription(serverKeyBytes, 'https://push.example/current')
    const { pushManager } = installBrowser({ existing: current })
    const save = vi.fn().mockResolvedValue(undefined)

    expect(await resyncPushSubscription(serverKey, true, save)).toBe(true)
    expect(pushManager.subscribe).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push.example/current' }))
  })

  it('never subscribes a browser that was not subscribed, or when notifications are off', async () => {
    const { pushManager } = installBrowser({ existing: null })
    const save = vi.fn()
    expect(await resyncPushSubscription(serverKey, true, save)).toBe(false)
    expect(await resyncPushSubscription(serverKey, false, save)).toBe(false)
    expect(await resyncPushSubscription(null, true, save)).toBe(false)
    expect(pushManager.subscribe).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('does nothing without notification permission', async () => {
    const old = fakeSubscription(new Uint8Array([9]), 'https://push.example/old')
    installBrowser({ permission: 'default', existing: old })
    const save = vi.fn()
    expect(await resyncPushSubscription(serverKey, true, save)).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })
})
