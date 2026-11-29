/**
 * Email verification: sending the link, and forgetting a verification when
 * the address it proved changes. The endpoints that redeem and resend it are
 * EmailVerificationController; registration and the profile call these.
 */

import { sendMail } from '@basicbenframework/core/mail'
import { issueToken, revokeTokens, TOKEN_KINDS } from '@basicbenframework/core/auth/tokens'
import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
// The site's mail/ first, then the CMS's.
import { renderMail } from '../site/mail-templates.ts'
import { siteName } from '../site/config.ts'
import { appUrl } from '../site/site.ts'
import { User } from '../models/User.ts'

/**
 * Issue a token and email the link.
 *
 * Registration sends the first one; the resend endpoint and an address change send the rest.
 */
export async function sendVerificationEmail(user: { id: number; name: string; email: string }) {
  const { token } = await issueToken(user.id, TOKEN_KINDS.EMAIL_VERIFICATION, {
    metadata: { email: user.email }
  })

  const verifyUrl = `${appUrl()}/verify/${token}`

  const body = renderMail('verify-email', {
    name: user.name,
    siteName: siteName(),
    verifyUrl
  })

  await sendMail({
    to: user.email,
    subject: 'Confirm your email address',
    ...body
  })

  await hooks.fire(CMS_HOOKS.EMAIL_VERIFICATION_SENT, { user, verifyUrl })

  return verifyUrl
}

/**
 * Invalidate outstanding links when the address changes, so a link sent to the
 * old address cannot verify the new one.
 */
export async function resetVerification(userId: number) {
  await revokeTokens(userId, TOKEN_KINDS.EMAIL_VERIFICATION)
  await User.update(userId, { email_verified: 0, email_verified_at: null })
}
