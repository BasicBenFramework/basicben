import { redeemToken, TOKEN_KINDS } from '@basicbenframework/core/auth/tokens'
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistration,
  verifyAuthentication
} from '@basicbenframework/core/auth/webauthn'
import { User } from '../models/User.ts'
import { Credential } from '../models/Credential.ts'
import type { Request, Response } from '../types/index.ts'
import { confirmPassword } from '../auth/confirm-password.ts'
import {
  CHALLENGE_TTL, rpId, rpName, allowedOrigins, issuePasskeyChallenge, redeemPasskeyChallenge
} from '../auth/passkeys.ts'
import { sessionFor } from '../auth/session.ts'
import { PasskeyChallenge } from '../models/PasskeyChallenge.ts'

export const PasskeyController = {
  /** Enrolled passkeys, for the account settings screen. */
  async list(req: Request, res: Response) {
    const credentials = await Credential.forUser(req.userId as number)

    return res.json({
      passkeys: credentials.map((c) => ({
        id: c.id,
        label: c.label,
        createdAt: c.created_at,
        lastUsedAt: c.last_used_at,
        backedUp: Boolean(c.backed_up)
      }))
    })
  },

  /** Options for navigator.credentials.create(). */
  async registerOptions(req: Request, res: Response) {
    const user = await confirmPassword(req, res)
    if (!user) return

    const existing = await Credential.forUser(user.id)

    const { options, challenge } = generateRegistrationOptions({
      rpId: rpId(),
      rpName: rpName(),
      user: {
        id: user.id,
        // An opaque handle rather than the row id: it is stored on the
        // authenticator and may be visible.
        handle: `user-${user.id}`,
        name: user.email,
        displayName: user.name
      },
      // Stops the same authenticator enrolling twice.
      excludeCredentials: existing.map((c) => ({ type: 'public-key', id: c.credential_id }))
    })

    const handle = await issuePasskeyChallenge(user.id, challenge)

    return res.json({ options, challengeHandle: handle })
  },

  /** Verify and store a new passkey. */
  async registerVerify(req: Request, res: Response) {
    const { challengeHandle, response, label } = req.body as {
      challengeHandle?: string
      response?: {
        id: string
        response: { clientDataJSON: string; attestationObject: string }
      }
      label?: string
    }

    if (!response) {
      return res.json({ error: 'No credential was supplied.' }, 400)
    }

    const redeemed = await redeemPasskeyChallenge(challengeHandle as string)
    // A redeemed token with no challenge in its metadata is as unusable as no
    // token at all — verifying against undefined would accept anything.
    if (!redeemed || redeemed.userId !== req.userId || !redeemed.challenge) {
      return res.json({ error: 'That enrolment attempt has expired. Please start again.' }, 400)
    }

    let result
    try {
      result = verifyRegistration({
        response,
        expectedChallenge: redeemed.challenge,
        expectedOrigin: allowedOrigins(),
        expectedRpId: rpId()
      })
    } catch (err) {
      return res.json({ error: (err as Error).message }, 400)
    }

    if (await Credential.findByCredentialId(result.credentialId)) {
      return res.json({ error: 'That passkey is already enrolled.' }, 409)
    }

    await Credential.create({
      user_id: req.userId,
      credential_id: result.credentialId,
      public_key: result.publicKey,
      algorithm: result.algorithm,
      sign_count: result.signCount,
      backed_up: result.backedUp ? 1 : 0,
      label: label || 'Passkey'
    })

    return res.json({ enrolled: true, credentialId: result.credentialId })
  },

  /**
   * Options for navigator.credentials.get(), as the second step of a login.
   *
   * Takes the 2FA challenge issued after a correct password, so it does not
   * reveal whether an account has passkeys to an unauthenticated caller.
   */
  async authenticateOptions(req: Request, res: Response) {
    const { challenge: loginChallenge } = req.body as { challenge?: string }

    // Peek rather than redeem: the login challenge is spent by /2fa/verify.
    const redeemed = await redeemToken(loginChallenge as string, TOKEN_KINDS.TWO_FACTOR_CHALLENGE)
    if (!redeemed) {
      return res.json({ error: 'That sign-in attempt has expired. Please start again.' }, 401)
    }

    const credentials = await Credential.forUser(redeemed.userId)
    if (credentials.length === 0) {
      return res.json({ error: 'No passkey is enrolled for this account.' }, 400)
    }

    const { options, challenge } = generateAuthenticationOptions({
      rpId: rpId(),
      allowCredentials: credentials.map((c) => ({ type: 'public-key', id: c.credential_id }))
    })

    // A fresh handle carrying both the webauthn challenge and the user, since
    // the login challenge has now been consumed.
    const handle = await issuePasskeyChallenge(redeemed.userId, challenge)

    return res.json({ options, challengeHandle: handle })
  },

  /**
   * Signing in with a passkey instead of a password: options with no
   * allowCredentials, so the browser offers whichever passkey this device
   * holds for the site. Nothing here says which accounts exist.
   */
  async signInOptions(_req: Request, res: Response) {
    const { options, challenge } = generateAuthenticationOptions({ rpId: rpId(), userVerification: 'required' })
    const challengeHandle = await PasskeyChallenge.issue(challenge, CHALLENGE_TTL)
    return res.json({ options, challengeHandle })
  },

  /**
   * The passkey's answer, exchanged for a session.
   *
   * The passkey replaces both the password and the second step, so the
   * authenticator must have verified the person (fingerprint, face or PIN),
   * not only that the device is present.
   */
  async signIn(req: Request, res: Response) {
    const { challengeHandle, response } = req.body as { challengeHandle?: string; response?: Record<string, unknown> }
    const failed = () => res.json({ error: 'That passkey could not sign you in.' }, 401)

    const challenge = await PasskeyChallenge.redeem(challengeHandle)
    if (!challenge) return res.json({ error: 'That sign-in attempt has expired. Please try again.' }, 401)

    const presentedId = (response as { id?: unknown } | undefined)?.id
    const credential = typeof presentedId === 'string' ? await Credential.findByCredentialId(presentedId) : undefined
    if (!credential) return failed()

    let signCount: number
    try {
      signCount = verifyAuthentication({
        response,
        credential: {
          credentialId: credential.credential_id,
          publicKey: credential.public_key,
          signCount: credential.sign_count
        },
        expectedChallenge: challenge,
        expectedOrigin: allowedOrigins(),
        expectedRpId: rpId(),
        requireUserVerification: true
      }).signCount
    } catch {
      return failed()
    }

    const user = await User.find(credential.user_id)
    if (!user) return failed()
    // After the signature, as the password path checks it after the password.
    if ((user as { disabled_at?: string | null }).disabled_at) {
      return res.json({ error: 'This account has been disabled.' }, 403)
    }

    await Credential.recordUse(credential.id, signCount)
    return res.json(sessionFor(user))
  },

  /** Remove a passkey. */
  async remove(req: Request, res: Response) {
    const user = await confirmPassword(req, res)
    if (!user) return

    const removed = await Credential.delete(user.id, Number(req.params.id))

    if (!removed) {
      return res.json({ error: 'Passkey not found' }, 404)
    }

    return res.json({ removed: true })
  }
}
