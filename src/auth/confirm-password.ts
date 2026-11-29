import { verifyPassword } from '@basicbenframework/core/auth'
import { User } from '../models/User.ts'
import type { Request, Response } from '../types/index.ts'

/**
 * Enrolling or removing a factor (a TOTP app, a passkey) is a credential change, so it needs the
 * password even though the caller is already signed in. Without this a stolen
 * session becomes permanent account takeover: the attacker enrols their own
 * factor and locks the owner out.
 */
export async function confirmPassword(req: Request, res: Response) {
  const { password } = req.body as { password?: string }
  const user = await User.find(req.userId as number)

  if (!user) {
    res.json({ error: 'User not found' }, 404)
    return null
  }

  if (!password || !(await verifyPassword(password, user.password))) {
    res.json({ error: 'Your current password is required.' }, 403)
    return null
  }

  return user
}
