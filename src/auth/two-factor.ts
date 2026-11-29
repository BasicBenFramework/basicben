/**
 * The second step of a password sign-in. AuthController starts it after a
 * correct password; TwoFactorController finishes it.
 */

import { issueToken, TOKEN_KINDS } from '@basicbenframework/core/auth/tokens'

// A challenge is the only thing standing between a correct password and a
// session, so it is short-lived and single use.
const CHALLENGE_TTL = 5 * 60 * 1000

/**
 * Start the second step of a login.
 *
 * Returns an opaque challenge rather than a session token. It lives in
 * auth_tokens, never as a JWT, so verifyJwt cannot return one and it can never
 * be mistaken for a session — which would bypass the second factor entirely.
 */
export async function issueChallenge(userId: number) {
  const { token, expiresAt } = await issueToken(userId, TOKEN_KINDS.TWO_FACTOR_CHALLENGE, {
    ttl: CHALLENGE_TTL
  })

  return { challenge: token, expiresAt }
}
