/**
 * Passkeys (WebAuthn): the relying party, and the server-side challenges a
 * ceremony needs. PasskeyController enrols and signs in with them;
 * TwoFactorController verifies one as a second factor.
 */

import { issueToken, redeemToken, TOKEN_KINDS } from '@basicbenframework/core/auth/tokens'
import { verifyAuthentication } from '@basicbenframework/core/auth/webauthn'
import { Credential } from '../models/Credential.ts'
import { siteName } from '../site/config.ts'
import { appUrl } from '../site/site.ts'

export const CHALLENGE_TTL = 5 * 60 * 1000

/**
 * The relying party is the domain, not the origin.
 *
 * Passkeys are bound to it: a credential enrolled on example.com does not work
 * on app.example.com unless rpId was set to the parent. Changing this
 * invalidates every enrolled passkey, so decide it before anyone enrols.
 */
export const rpId = () => process.env.WEBAUTHN_RP_ID || new URL(appUrl()).hostname
export const rpName = () => siteName()

/** Origins a response may claim. */
export const allowedOrigins = () =>
  (process.env.WEBAUTHN_ORIGINS || appUrl()).split(',').map((o) => o.trim()).filter(Boolean)

/**
 * Store a challenge server-side.
 *
 * This cannot be stateless. A challenge the client chooses is not a challenge —
 * the server must have issued it, and it must be usable once.
 */
export async function issuePasskeyChallenge(userId: number, challenge: string) {
  const { token } = await issueToken(userId, TOKEN_KINDS.WEBAUTHN_CHALLENGE, {
    ttl: CHALLENGE_TTL,
    metadata: { challenge }
  })
  return token
}

export async function redeemPasskeyChallenge(handle: string) {
  const redeemed = await redeemToken(handle, TOKEN_KINDS.WEBAUTHN_CHALLENGE)
  if (!redeemed) return null

  return {
    userId: redeemed.userId,
    challenge: (redeemed.metadata as { challenge?: string } | null)?.challenge
  }
}

/**
 * Verify a passkey assertion as a second factor.
 *
 * For TwoFactorController, which owns the verify endpoint — passkeys are one
 * method behind it rather than a separate login flow.
 */
export async function verifyPasskeyAssertion({
  challengeHandle,
  response
}: {
  challengeHandle?: string
  response?: Record<string, unknown>
}) {
  const redeemed = await redeemPasskeyChallenge(challengeHandle as string)
  if (!redeemed?.challenge) return { ok: false as const, error: 'That sign-in attempt has expired.' }

  const presentedId = (response as { id?: string })?.id
  const credential = presentedId ? await Credential.findByCredentialId(presentedId) : undefined

  // The credential has to belong to the account that started this sign-in.
  if (!credential || credential.user_id !== redeemed.userId) {
    return { ok: false as const, error: 'That passkey is not enrolled for this account.' }
  }

  try {
    const result = verifyAuthentication({
      response,
      credential: {
        credentialId: credential.credential_id,
        publicKey: credential.public_key,
        signCount: credential.sign_count
      },
      expectedChallenge: redeemed.challenge,
      expectedOrigin: allowedOrigins(),
      expectedRpId: rpId()
    })

    await Credential.recordUse(credential.id, result.signCount)

    return { ok: true as const, userId: credential.user_id }
  } catch (err) {
    return { ok: false as const, error: (err as Error).message }
  }
}
