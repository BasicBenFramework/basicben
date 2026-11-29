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
 * The direct `auth_tokens` queries here (list, peek, revoke, release) are what
 * core's token module does not offer yet.
 */

import { getDb } from '@basicbenframework/core/db'
import { issueToken, redeemToken, hashToken } from '@basicbenframework/core/auth/tokens'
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

/** A pending invitation row as the admin sees it. */
interface InvitationRow {
  id: number
  metadata: string | null
  expires_at: string
  created_at: string
  invited_by: string | null
}

function parseMetadata(raw: string | null): InvitationMetadata | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed.email === 'string' ? parsed : null
  } catch {
    return null
  }
}

/** Invitations nobody has accepted yet, and which have not expired. Newest first. */
export async function pendingInvitations(): Promise<Array<InvitationRow & { meta: InvitationMetadata }>> {
  const db = await getDb()
  const rows = (await db.all(
    `SELECT auth_tokens.id, auth_tokens.metadata, auth_tokens.expires_at, auth_tokens.created_at,
            users.name AS invited_by
     FROM auth_tokens
     LEFT JOIN users ON users.id = auth_tokens.user_id
     WHERE auth_tokens.kind = ? AND auth_tokens.used_at IS NULL AND auth_tokens.expires_at > ?
     ORDER BY auth_tokens.created_at DESC, auth_tokens.id DESC`,
    [INVITATION_KIND, new Date().toISOString()]
  )) as InvitationRow[]

  return rows.flatMap((row) => {
    const parsed = parseMetadata(row.metadata)
    return parsed ? [{ ...row, meta: parsed }] : []
  })
}

/**
 * Look a live invitation up without spending it.
 *
 * The framework's redeemToken consumes on read, which is right for the accept
 * but wrong for the page that has to show who the invitation is for before
 * anyone has typed a password.
 */
export async function peekInvitation(token: unknown): Promise<{ hash: string; meta: InvitationMetadata } | null> {
  if (!token || typeof token !== 'string') return null

  const db = await getDb()
  const hash = hashToken(token)
  const row = await db.get(
    `SELECT metadata FROM auth_tokens
     WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?`,
    [hash, INVITATION_KIND, new Date().toISOString()]
  )

  const parsed = row ? parseMetadata(row.metadata) : null
  return parsed ? { hash, meta: parsed } : null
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
  const db = await getDb()
  const now = new Date().toISOString()
  for (const pending of await pendingInvitations()) {
    if (pending.meta.email.toLowerCase() === meta.email.toLowerCase()) {
      await db.run('UPDATE auth_tokens SET used_at = ? WHERE id = ?', [now, pending.id])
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
  const db = await getDb()
  const revoked = await db.run(
    'UPDATE auth_tokens SET used_at = ? WHERE id = ? AND kind = ? AND used_at IS NULL',
    [new Date().toISOString(), id, INVITATION_KIND]
  )
  return (revoked.changes ?? 0) === 1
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
