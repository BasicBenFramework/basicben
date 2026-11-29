/**
 * Account management: the queries behind the Users screen.
 *
 * The admin role is the one thing this must never let go to zero: an install
 * with no active admin has nobody who can grant the role back, and the only
 * fix is a hand-written SQL statement on the server. So every write that can
 * take admin away from someone — a role change, a disable, a delete — goes
 * through a conditional statement that refuses to remove the last active
 * admin. The functions here return `false` for that refusal; the controller
 * turns it into a 409. Refusing to let an admin do it to *themselves* is the
 * controller's rule, since only it knows who is asking.
 *
 * The last-admin rule is enforced in the UPDATE/DELETE itself rather than by
 * counting first and writing second. Two admins demoting each other at the
 * same moment would both count two, both proceed, and leave none; a single
 * conditional statement cannot interleave like that.
 */

import { getDb } from '@basicbenframework/core/db'
import { isValidRole } from '@basicbenframework/core/auth/permissions'
import { ROLES } from '../auth/permissions.ts'
import { revokeSessions } from '../auth/session.ts'

/**
 * The guard every admin-removing statement carries.
 *
 * True when the row being changed is not an active admin, or when some other
 * active admin would remain afterwards. `?` is the id of the row being
 * changed, so it is excluded from the count.
 */
export const KEEPS_AN_ADMIN = `(
  role != 'admin'
  OR disabled_at IS NOT NULL
  OR (SELECT COUNT(*) FROM users AS others
      WHERE others.role = 'admin' AND others.disabled_at IS NULL AND others.id != ?) > 0
)`

export const LAST_ADMIN = 'This is the only active admin. Make someone else an admin first.'

/** One row of the listing. Never the password; the address is fine here, behind user.manage. */
export interface UserRow {
  id: number
  name: string
  email: string
  role: string
  slug: string | null
  email_verified: number | null
  disabled_at: string | null
  created_at: string
  post_count: number | string
}

export function present(row: UserRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    slug: row.slug,
    email_verified: Boolean(row.email_verified),
    disabled_at: row.disabled_at,
    created_at: row.created_at,
    // Postgres returns COUNT(*) as a bigint, which arrives as a string.
    post_count: Number(row.post_count ?? 0)
  }
}

const SELECT_USERS = `
  SELECT users.id, users.name, users.email, users.role, users.slug,
         users.email_verified, users.disabled_at, users.created_at,
         (SELECT COUNT(*) FROM posts WHERE posts.user_id = users.id) AS post_count
  FROM users
`

export async function findUserRow(id: number): Promise<UserRow | undefined> {
  const db = await getDb()
  return db.get(`${SELECT_USERS} WHERE users.id = ?`, [id])
}

/**
 * Everyone, a page at a time, newest first.
 *
 * `search` matches name or address; `role` narrows to one role (an unknown
 * one is ignored). The post count rides along so the delete dialog knows
 * whether to ask where their posts should go.
 */
export async function listUsers(options: { search?: string; role?: string; perPage: number; offset: number }): Promise<{ rows: UserRow[]; total: number }> {
  const db = await getDb()

  const conditions: string[] = []
  const params: unknown[] = []

  const search = (options.search ?? '').trim()
  if (search) {
    // Lowered on both sides because LIKE is case-insensitive on SQLite and
    // not on Postgres. `%` and `_` in the search are literals, not wildcards.
    const needle = `%${search.toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`
    conditions.push("(LOWER(users.name) LIKE ? ESCAPE '\\' OR LOWER(users.email) LIKE ? ESCAPE '\\')")
    params.push(needle, needle)
  }

  const role = options.role
  if (role && isValidRole(role)) {
    conditions.push('users.role = ?')
    params.push(role)
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

  const counted = await db.get(`SELECT COUNT(*) AS total FROM users ${where}`, params)
  const total = Number(counted?.total ?? 0)

  // `id` breaks ties: created_at alone is not a total order, and paginating
  // a partial one serves a row twice and another never.
  const rows = (await db.all(
    `${SELECT_USERS} ${where}
     ORDER BY users.created_at DESC, users.id DESC
     LIMIT ? OFFSET ?`,
    [...params, options.perPage, options.offset]
  )) as UserRow[]

  return { rows, total }
}

/**
 * Change someone's role. False when that would leave no active admin.
 *
 * A role change ends the account's sessions. The auth middleware reads the
 * role fresh on every request, so the new role would apply anyway; revoking
 * makes the change unmistakable — the client re-signs in and gets claims
 * that match, rather than carrying a token whose `role` says otherwise.
 */
export async function changeRole(id: number, role: string): Promise<boolean> {
  // Promoting to admin can never strand the site, so only a change *away*
  // from admin carries the guard.
  const db = await getDb()
  const changed = role === ROLES.ADMIN
    ? await db.run('UPDATE users SET role = ? WHERE id = ?', [role, id])
    : await db.run(`UPDATE users SET role = ? WHERE id = ? AND ${KEEPS_AN_ADMIN}`, [role, id, id])

  if ((changed.changes ?? 0) !== 1) return false

  // Only once the change has actually been made.
  await revokeSessions(id)
  return true
}

/**
 * Switch an account off without deleting it. False when that would leave no
 * active admin.
 *
 * Their posts keep their byline and nothing has to be reassigned. Sessions
 * end immediately, and sign-in refuses the account until it is enabled.
 */
export async function disableUser(id: number): Promise<boolean> {
  const db = await getDb()
  const changed = await db.run(
    `UPDATE users SET disabled_at = ? WHERE id = ? AND ${KEEPS_AN_ADMIN}`,
    [new Date().toISOString(), id, id]
  )

  if ((changed.changes ?? 0) !== 1) return false

  await revokeSessions(id)
  return true
}

/**
 * Switch an account back on. False when there is no such account.
 *
 * Their old sessions stay dead — disabling bumped the token version — so
 * they sign in again, which is what you would want after a suspension.
 */
export async function enableUser(id: number): Promise<boolean> {
  const db = await getDb()
  const changed = await db.run('UPDATE users SET disabled_at = NULL WHERE id = ?', [id])
  return (changed.changes ?? 0) === 1
}

/**
 * Remove an account, moving its posts and uploads to `reassignTo` first (or,
 * with null, leaving its uploads unowned). False when that would leave no
 * active admin, in which case nothing has changed.
 *
 * A post cannot lose its author — `posts.user_id` is NOT NULL and has no
 * cascade, deliberately, because deleting someone should never silently
 * delete what they published. Pages carry no author in this schema, so there
 * is nothing of theirs to move.
 *
 * Their credentials — API tokens, single-use links, second factors,
 * passkeys — are deleted explicitly rather than left to ON DELETE CASCADE,
 * since not every driver this runs on enforces foreign keys by default.
 */
export async function deleteUser(id: number, reassignTo: number | null): Promise<boolean> {
  const db = await getDb()

  // One transaction, so a refused delete does not leave the posts already
  // moved to someone else, and a failed move does not leave a half-deleted
  // account. Throwing is how the refusal rolls the moves back.
  const refused = Symbol('last admin')

  try {
    await db.transaction(async (tx: any) => {
      if (reassignTo !== null) {
        await tx.run('UPDATE posts SET user_id = ? WHERE user_id = ?', [reassignTo, id])
        await tx.run('UPDATE media SET user_id = ? WHERE user_id = ?', [reassignTo, id])
      } else {
        await tx.run('UPDATE media SET user_id = NULL WHERE user_id = ?', [id])
      }

      await tx.run('UPDATE comments SET user_id = NULL WHERE user_id = ?', [id])
      await tx.run('DELETE FROM api_tokens WHERE user_id = ?', [id])
      await tx.run('DELETE FROM auth_tokens WHERE user_id = ?', [id])
      await tx.run('DELETE FROM user_two_factor WHERE user_id = ?', [id])
      await tx.run('DELETE FROM user_credentials WHERE user_id = ?', [id])

      const deleted = await tx.run(`DELETE FROM users WHERE id = ? AND ${KEEPS_AN_ADMIN}`, [id, id])
      if ((deleted.changes ?? 0) !== 1) throw refused
    })
  } catch (err) {
    if (err === refused) return false
    throw err
  }

  return true
}
