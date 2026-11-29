/**
 * Invitations: a single-use link that turns into an account.
 *
 * Stored in core's `auth_tokens` under a kind of their own. Kinds are plain
 * strings in the framework, not a closed enum, so this needs no framework
 * change and no table of its own. The row's `user_id` is the person who sent
 * the invitation — the invitee has no account to point at yet, and the column
 * is NOT NULL — and who it is for travels in `metadata`. A consequence worth
 * knowing: deleting the sender cascades their pending invitations away, which
 * is the behaviour you would want anyway.
 *
 * Listing, peeking and revoking go through core's token module. The one raw
 * query left is `releaseInvitation`, which hands a spent token back: core has
 * no un-redeem, and nothing else should want one.
 */

import { getDb } from '@basicbenframework/core/db'
import { issueToken, redeemToken, hashToken, listTokens, peekToken, revokeToken } from '@basicbenframework/core/auth/tokens'
import { sendMail } from '@basicbenframework/core/mail'
// The site's mail/ first, then the CMS's.
import { renderMail } from '../site/mail-templates.ts'
import { siteName } from '../site/config.ts'
import { appUrl } from '../site/site.ts'

/** The auth_tokens kind for an invitation. */
export const INVITATION_KIND = 'invitation'

const INVITATION_TTL = 7 * 24 * 60 * 60 * 1000 // 7 days

export interface InvitationMetadata {
  email: string
  role: string
  name?: string | null
}

/** A pending invitation as the admin sees it. */
interface InvitationRow {
  id: number
  expires_at: string
  created_at: string
  invited_by: string | null
}

function asMetadata(value: unknown): InvitationMetadata | null {
  const meta = value as InvitationMetadata | null
  return meta && typeof meta === 'object' && typeof meta.email === 'string' ? meta : null
}

/** Invitations nobody has accepted yet, and which have not expired. Newest first. */
export async function pendingInvitations(): Promise<Array<InvitationRow & { meta: InvitationMetadata }>> {
  const tokens = await listTokens(INVITATION_KIND)
  if (tokens.length === 0) return []

  // Who sent each one: the token's user_id is the inviter.
  const senders = [...new Set(tokens.map((token) => token.userId))]
  const db = await getDb()
  const names = new Map(
    ((await db.all(
      `SELECT id, name FROM users WHERE id IN (${senders.map(() => '?').join(', ')})`,
      senders
    )) as Array<{ id: number; name: string | null }>).map((user) => [user.id, user.name])
  )

  return tokens.flatMap((token) => {
    const meta = asMetadata(token.metadata)
    return meta
      ? [{ id: token.id, expires_at: token.expiresAt, created_at: token.createdAt, invited_by: names.get(token.userId) ?? null, meta }]
      : []
  })
}

/**
 * Look a live invitation up without spending it.
 *
 * redeemToken consumes on read, which is right for the accept but wrong for
 * the page that has to show who the invitation is for before anyone has typed
 * a password.
 */
export async function peekInvitation(token: unknown): Promise<{ hash: string; meta: InvitationMetadata } | null> {
  if (!token || typeof token !== 'string') return null

  const record = await peekToken(token, INVITATION_KIND)
  const meta = record ? asMetadata(record.metadata) : null
  return meta ? { hash: hashToken(token), meta } : null
}

/**
 * Issue an invitation and email its link.
 *
 * Sending another invitation to the same address replaces the earlier one,
 * so the newest email is always the one that works and the pending list
 * never shows the same person twice. `sent` is false when the invitation
 * exists but the mail could not be sent; the admin can resend it.
 */
export async function invite(
  inviter: { id: number; name?: string | null },
  meta: InvitationMetadata
): Promise<{ expiresAt: Date; sent: boolean }> {
  for (const pending of await pendingInvitations()) {
    if (pending.meta.email.toLowerCase() === meta.email.toLowerCase()) {
      await revokeToken(pending.id, { kind: INVITATION_KIND })
    }
  }

  const { token, expiresAt } = await issueToken(inviter.id, INVITATION_KIND, {
    ttl: INVITATION_TTL,
    metadata: { email: meta.email, role: meta.role, name: meta.name ?? null } satisfies InvitationMetadata
  })

  const inviteUrl = `${appUrl()}/invite/${token}`

  try {
    await sendMail({
      to: meta.email,
      subject: `You're invited to ${siteName()}`,
      ...renderMail('invitation', {
        inviterName: inviter.name ?? 'An administrator',
        siteName: siteName(),
        roleLabel: /^[aeiou]/.test(meta.role) ? `an ${meta.role}` : `a ${meta.role}`,
        inviteUrl
      })
    })
  } catch (err) {
    console.error('Failed to send invitation email:', (err as Error).message)
    return { expiresAt, sent: false }
  }

  return { expiresAt, sent: true }
}

/** Withdraw an invitation, so its link stops working. False when there is no live one. */
export async function revokeInvitation(id: number): Promise<boolean> {
  return revokeToken(id, { kind: INVITATION_KIND })
}

/**
 * Spend an invitation. The atomic step: a single conditional UPDATE, so two
 * tabs submitting the same link cannot both create an account.
 */
export async function redeemInvitation(token: string): Promise<boolean> {
  return Boolean(await redeemToken(token, INVITATION_KIND))
}

/** Hand a spent invitation back, after the account it was for could not be created. */
export async function releaseInvitation(hash: string): Promise<void> {
  const db = await getDb()
  await db.run('UPDATE auth_tokens SET used_at = NULL WHERE token_hash = ? AND kind = ?', [hash, INVITATION_KIND])
}
