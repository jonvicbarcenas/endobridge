import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto'

/**
 * Minimal Web Push sender (RFC 8030) with VAPID (RFC 8292) and aes128gcm
 * payload encryption (RFC 8188 / RFC 8291), built on node:crypto so no extra
 * dependency is needed.
 */

export interface PushSubscriptionKeys {
  p256dh: string
  auth: string
}

export interface PushTarget {
  endpoint: string
  keys: PushSubscriptionKeys
}

export interface VapidKeys {
  /** Uncompressed P-256 public key, base64url (65 bytes). */
  publicKey: string
  /** P-256 private scalar, base64url (32 bytes). */
  privateKey: string
  /** Contact for the push service, e.g. mailto:team@example.com. */
  subject: string
}

export class PushDeliveryError extends Error {
  readonly statusCode: number | null
  /**
   * The subscription can never be delivered to again and should be removed:
   * it is gone (404/410), or it was made for a different server key (401/403).
   */
  readonly expired: boolean

  constructor(message: string, statusCode: number | null) {
    super(message)
    this.name = 'PushDeliveryError'
    this.statusCode = statusCode
    this.expired = statusCode === 404 || statusCode === 410 || statusCode === 401 || statusCode === 403
  }
}

export function base64UrlEncode(buffer: Buffer | Uint8Array) {
  return Buffer.from(buffer).toString('base64url')
}

export function base64UrlDecode(value: string) {
  return Buffer.from(value, 'base64url')
}

function hmac(key: Buffer, data: Buffer) {
  return createHmac('sha256', key).update(data).digest()
}

/** HKDF (RFC 5869) for output lengths up to 32 bytes. */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number) {
  const prk = hmac(salt, ikm)
  return hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length)
}

export function generateVapidKeys(): Omit<VapidKeys, 'subject'> {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    publicKey: base64UrlEncode(ecdh.getPublicKey()),
    privateKey: base64UrlEncode(ecdh.getPrivateKey()),
  }
}

function vapidPrivateKeyObject(keys: Omit<VapidKeys, 'subject'>): KeyObject {
  const publicKey = base64UrlDecode(keys.publicKey)
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error('invalid VAPID public key')
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: keys.privateKey,
      x: base64UrlEncode(publicKey.subarray(1, 33)),
      y: base64UrlEncode(publicKey.subarray(33, 65)),
    },
    format: 'jwk',
  })
}

/** Authorization header value for one push service origin. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, nowSeconds = Math.floor(Date.now() / 1000)) {
  const audience = new URL(endpoint).origin
  const header = base64UrlEncode(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = base64UrlEncode(
    Buffer.from(JSON.stringify({ aud: audience, exp: nowSeconds + 12 * 60 * 60, sub: keys.subject })),
  )
  const unsigned = `${header}.${claims}`
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: vapidPrivateKeyObject(keys),
    dsaEncoding: 'ieee-p1363',
  })
  return `vapid t=${unsigned}.${base64UrlEncode(signature)}, k=${keys.publicKey}`
}

/**
 * Encrypts a payload for one subscription (aes128gcm). `salt` and
 * `serverKeys` can be passed for deterministic tests.
 */
export function encryptPushPayload(
  payload: Buffer,
  keys: PushSubscriptionKeys,
  options: { salt?: Buffer; serverPrivateKey?: Buffer } = {},
) {
  const userAgentPublic = base64UrlDecode(keys.p256dh)
  const authSecret = base64UrlDecode(keys.auth)
  if (userAgentPublic.length !== 65) throw new Error('invalid subscription key')
  if (authSecret.length < 16) throw new Error('invalid subscription auth secret')

  const server = createECDH('prime256v1')
  if (options.serverPrivateKey) server.setPrivateKey(options.serverPrivateKey)
  else server.generateKeys()
  const serverPublic = server.getPublicKey()
  const sharedSecret = server.computeSecret(userAgentPublic)
  const salt = options.salt ?? randomBytes(16)

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), userAgentPublic, serverPublic])
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32)
  const contentKey = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12)

  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce)
  // 0x02 marks the last (and only) record; no padding.
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final()])
  const ciphertext = Buffer.concat([encrypted, cipher.getAuthTag()])

  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(4096)
  const header = Buffer.concat([salt, recordSize, Buffer.from([serverPublic.length]), serverPublic])
  return Buffer.concat([header, ciphertext])
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer }) => Promise<{
  ok: boolean
  status: number
}>

export async function sendWebPush(
  target: PushTarget,
  payload: unknown,
  keys: VapidKeys,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ttlSeconds = 60 * 60,
) {
  let url: URL
  try {
    url = new URL(target.endpoint)
  } catch {
    throw new PushDeliveryError('invalid push endpoint', null)
  }
  if (url.protocol !== 'https:') throw new PushDeliveryError('push endpoint must use https', null)

  const body = encryptPushPayload(Buffer.from(JSON.stringify(payload)), target.keys)
  let response: { ok: boolean; status: number }
  try {
    response = await fetchImpl(target.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidAuthorization(target.endpoint, keys),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttlSeconds),
        Urgency: 'high',
      },
      body,
    })
  } catch (error) {
    throw new PushDeliveryError(error instanceof Error ? `network error: ${error.message}` : 'network error', null)
  }
  if (!response.ok) {
    throw new PushDeliveryError(`push service responded ${response.status}`, response.status)
  }
}
