/**
 * Inviting people by address, and the public accept page their link opens.
 *
 * Management routes are behind `user.manage`; `show` and `accept` are public,
 * because the person holding the link has no account yet. Storage and mail
 * are services/invitations.ts.
 */

import { validate, rules } from '@basicbenframework/core/validation'
import { hashPassword } from '@basicbenframework/core/auth'
import { isValidRole } from '@basicbenframework/core/auth/permissions'
import { User } from '../models/User.ts'
import { issueSessionToken } from '../auth/session.ts'
import { siteName } from '../site/config.ts'
import {
  invite, pendingInvitations, peekInvitation, revokeInvitation, redeemInvitation, releaseInvitation
} from '../services/invitations.ts'
import type { Request, Response } from '../types/index.ts'

const INVALID_INVITATION = 'This invitation is invalid, has expired, or has already been used.'

export const InvitationController = {
  /** Invite someone by address. A second invitation to the same address replaces the first. */
  async store(req: Request, res: Response) {
    const result = await validate(req.body, {
      email: [rules.required, rules.email],
      role: [rules.required, rules.string],
      name: [rules.optional, rules.string]
    })

    if (result.fails()) return res.json({ errors: result.errors }, 422)

    const body = result.values as { email: string; name?: string | null; role: string }
    const email = body.email.trim()
    const role = body.role
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : null

    if (!isValidRole(role)) {
      return res.json({ errors: { role: ['Unknown role'] } }, 422)
    }

    // Behind user.manage, so saying the address is taken leaks nothing the
    // admin could not see in the users table anyway.
    if (await User.findByEmail(email)) {
      return res.json({ error: 'Someone with that email already has an account.' }, 409)
    }

    const inviter = await User.find(req.userId!)
    const { expiresAt, sent } = await invite({ id: req.userId!, name: inviter?.name }, { email, role, name })

    // The invitation exists either way, and the admin can resend it. Saying
    // "invited" when the mail never left would leave them waiting on it.
    if (!sent) {
      return res.json({ error: 'The invitation was created but the email could not be sent. Try again shortly.' }, 502)
    }

    res.json({ message: `Invitation sent to ${email}.`, expiresAt: expiresAt.toISOString() }, 201)
  },

  /** Invitations nobody has accepted yet, and which have not expired. */
  async index(_req: Request, res: Response) {
    const pending = await pendingInvitations()

    res.json({
      invitations: pending.map((row) => ({
        id: row.id,
        email: row.meta.email,
        name: row.meta.name ?? null,
        role: row.meta.role,
        invited_by: row.invited_by,
        expires_at: row.expires_at,
        created_at: row.created_at
      }))
    })
  },

  /** Withdraw an invitation, so its link stops working. */
  async destroy(req: Request, res: Response) {
    const id = Number.parseInt(req.params.id, 10)
    if (!Number.isInteger(id) || id <= 0) return res.json({ error: 'Invitation not found' }, 404)

    if (!(await revokeInvitation(id))) return res.json({ error: 'Invitation not found' }, 404)

    res.json({ message: 'Invitation revoked.' })
  },

  /**
   * What the accept page needs to show: who this is for, and where.
   *
   * Public, because the person holding the link has no account yet. The link
   * is the credential — 32 random bytes — so answering for it reveals nothing
   * to someone who does not already have the email.
   */
  async show(req: Request, res: Response) {
    const invitation = await peekInvitation(req.params.token)
    if (!invitation) return res.json({ error: INVALID_INVITATION }, 404)

    res.json({
      email: invitation.meta.email,
      name: invitation.meta.name ?? null,
      role: invitation.meta.role,
      siteName: siteName()
    })
  },

  /**
   * Turn an invitation into an account and sign it in.
   *
   * Deliberately not subject to DISABLE_REGISTRATION: on a closed site an
   * invitation is the *only* way a new person gets in, and it is an admin who
   * opened the door, not the visitor. The address counts as verified because
   * following the emailed link is exactly what verification asks for.
   */
  async accept(req: Request, res: Response) {
    const result = await validate(req.body, {
      name: [rules.required, rules.string, rules.min(2)],
      password: [rules.required, rules.min(8)]
    })

    if (result.fails()) return res.json({ errors: result.errors }, 422)

    const { name, password } = result.values as { name: string; password: string }
    const token = req.params.token

    const invitation = await peekInvitation(token)
    if (!invitation) return res.json({ error: INVALID_INVITATION }, 404)

    const { email, role } = invitation.meta

    // The address may have registered on its own since the invitation went
    // out. Checked before the token is spent, so the link still works if the
    // other account is removed.
    if (await User.findByEmail(email) || !isValidRole(role)) {
      return res.json({ error: 'An account with this email already exists. Sign in instead.' }, 409)
    }

    // Hashed before the claim, so the slow part cannot widen the window
    // between spending the token and creating the account.
    const hashed = await hashPassword(password)

    if (!(await redeemInvitation(token))) return res.json({ error: INVALID_INVITATION }, 404)

    let user
    try {
      user = await User.create({
        name,
        email,
        password: hashed,
        role,
        email_verified: 1,
        email_verified_at: new Date().toISOString()
      })
    } catch (err) {
      // Most likely the address was taken between the check and the insert.
      // Hand the link back, so the invitation is not lost to a race the
      // invitee did not cause.
      await releaseInvitation(invitation.hash)
      console.error('Failed to create invited account:', (err as Error).message)
      return res.json({ error: 'Could not create the account. Please try again.' }, 409)
    }

    const sessionToken = issueSessionToken({ id: user.id, role, email_verified: 1, token_version: 0 })

    // The same shape login returns, so the client stores it the same way.
    res.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role,
        email_verified: true
      },
      token: sessionToken
    })
  }
}
