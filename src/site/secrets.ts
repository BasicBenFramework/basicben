/**
 * Encryption for secrets kept in site settings (storage keys, API keys).
 *
 * Core's `seal`/`open`: AES-256-GCM under a key derived from APP_KEY with the
 * context below. A stored value reads `enc:v1:<iv>.<tag>.<ciphertext>`
 * (base64url). The context and format are what this module wrote before core
 * had them, so values stored by earlier versions open unchanged.
 *
 * GCM authenticates as well as encrypts, so a value edited in the database, or
 * written under another APP_KEY, fails to decrypt rather than decrypting to
 * garbage. Changing APP_KEY therefore loses these settings: `decryptSecret`
 * returns null, the Configuration screen shows them as unreadable, and they
 * have to be entered again. That is the trade for not keeping a second key.
 */

import { seal, open, isSealed } from '@basicbenframework/core/auth/seal'

/** A label, so this key is never the same bytes as anything else APP_KEY signs. */
const CONTEXT = 'basicben-cms settings v1'

export function isEncrypted(value: unknown): boolean {
  return isSealed(value)
}

export function encryptSecret(plain: string, appKey = process.env.APP_KEY): string {
  if (!appKey) throw new Error('APP_KEY is required to store a secret setting')
  return seal(plain, appKey, { context: CONTEXT })
}

/** The plain value, or null when it cannot be read (another APP_KEY, edited, not encrypted). */
export function decryptSecret(stored: string | null | undefined, appKey = process.env.APP_KEY): string | null {
  if (!stored || !appKey) return null
  return open(stored, appKey, { context: CONTEXT })
}
