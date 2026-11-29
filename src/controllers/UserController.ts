/**
 * The people who can sign in: listing them, changing what they may do,
 * switching them off and removing them. Inviting new ones is
 * InvitationController.
 *
 * Every route here is behind `user.manage`, which only an admin holds. That
 * makes the admin role the one thing this must never let go to zero; the
 * statements that enforce it live in services/users.ts, which says how. The
 * rule this controller adds is that an admin may not demote, disable or
 * delete themselves.
 */

import { validate, rules } from '@basicbenframework/core/validation'
import { isValidRole } from '@basicbenframework/core/auth/permissions'
import { ROLES } from '../auth/permissions.ts'
import { User } from '../models/User.ts'
import { paginationFrom, meta } from '../models/pagination.ts'
import {
  LAST_ADMIN, present, findUserRow, listUsers, changeRole, disableUser, enableUser, deleteUser,
  type UserRow
} from '../services/users.ts'
import type { Request, Response } from '../types/index.ts'

function idParam(req: Request): number | null {
  const id = Number.parseInt(req.params.id, 10)
  return Number.isInteger(id) && id > 0 ? id : null
}

export const UserController = {
  /**
   * Everyone, a page at a time, newest first.
   *
   * `?search=` matches name or address; `?role=` narrows to one role.
   */
  async index(req: Request, res: Response) {
    const { page, perPage, offset } = paginationFrom(req.query)
    const { rows, total } = await listUsers({ search: req.query.search, role: req.query.role, perPage, offset })

    res.json({
      users: rows.map(present),
      roles: Object.values(ROLES),
      meta: meta(page, perPage, total)
    })
  },

  /** Rename someone, or change their role. A role change ends their sessions. */
  async update(req: Request, res: Response) {
    const id = idParam(req)
    if (!id) return res.json({ error: 'User not found' }, 404)

    const target = await findUserRow(id)
    if (!target) return res.json({ error: 'User not found' }, 404)

    const { name, role } = req.body as { name?: unknown; role?: unknown }

    if (name !== undefined) {
      const result = await validate({ name }, { name: [rules.required, rules.string, rules.min(2)] })
      if (result.fails()) return res.json({ errors: result.errors }, 422)
    }

    if (role !== undefined && (typeof role !== 'string' || !isValidRole(role))) {
      return res.json({ errors: { role: ['Unknown role'] } }, 422)
    }

    const roleChanges = typeof role === 'string' && role !== target.role

    if (roleChanges) {
      // Your own role is the one change that can strand you: demote yourself
      // and the screen you are on stops working mid-click. Another admin can
      // do it for you.
      if (id === req.userId) {
        return res.json({ error: 'You cannot change your own role. Ask another admin.' }, 400)
      }

      if (!(await changeRole(id, role))) {
        return res.json({ error: LAST_ADMIN }, 409)
      }
    }

    if (typeof name === 'string' && name !== target.name) {
      await User.update(id, { name })
    }

    res.json({ user: present((await findUserRow(id)) as UserRow) })
  },

  /** Switch an account off without deleting it. Sessions end immediately. */
  async disable(req: Request, res: Response) {
    const id = idParam(req)
    if (!id) return res.json({ error: 'User not found' }, 404)

    const target = await findUserRow(id)
    if (!target) return res.json({ error: 'User not found' }, 404)

    if (id === req.userId) {
      return res.json({ error: 'You cannot disable your own account.' }, 400)
    }

    if (target.disabled_at) {
      return res.json({ user: present(target) })
    }

    if (!(await disableUser(id))) {
      return res.json({ error: LAST_ADMIN }, 409)
    }

    res.json({ user: present((await findUserRow(id)) as UserRow) })
  },

  /** Switch an account back on. Their old sessions stay dead. */
  async enable(req: Request, res: Response) {
    const id = idParam(req)
    if (!id) return res.json({ error: 'User not found' }, 404)

    if (!(await enableUser(id))) return res.json({ error: 'User not found' }, 404)

    res.json({ user: present((await findUserRow(id)) as UserRow) })
  },

  /**
   * Remove an account.
   *
   * Someone with posts is deleted only with `?reassign=<userId>`, which moves
   * their posts (trashed ones included) and their uploads to that person
   * first, the way WordPress asks "attribute all content to…".
   */
  async destroy(req: Request, res: Response) {
    const id = idParam(req)
    if (!id) return res.json({ error: 'User not found' }, 404)

    const target = await findUserRow(id)
    if (!target) return res.json({ error: 'User not found' }, 404)

    if (id === req.userId) {
      return res.json({ error: 'You cannot delete your own account.' }, 400)
    }

    const postCount = Number(target.post_count ?? 0)
    const reassignTo = req.query.reassign ? Number.parseInt(req.query.reassign, 10) : null

    if (postCount > 0 && !reassignTo) {
      return res.json(
        {
          error: `${target.name} has ${postCount} post${postCount === 1 ? '' : 's'}. Choose someone to reassign them to.`,
          post_count: postCount
        },
        409
      )
    }

    if (reassignTo !== null) {
      if (!Number.isInteger(reassignTo) || reassignTo === id || !(await User.find(reassignTo))) {
        return res.json({ errors: { reassign: ['Choose another existing user to receive the content'] } }, 422)
      }
    }

    if (!(await deleteUser(id, reassignTo))) {
      return res.json({ error: LAST_ADMIN }, 409)
    }

    res.json({ message: `${target.name} was deleted.`, reassigned: reassignTo ? postCount : 0 })
  }
}
