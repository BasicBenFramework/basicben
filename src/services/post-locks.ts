/**
 * The editor's lock on a post, as the write paths see it. The lock endpoints
 * are PostLockController; every PostController write that changes a post's
 * text asks `lockConflict` first.
 */

import { PostLock, LOCK_HEARTBEAT_MS, LOCK_TTL_MS, type PostLockState } from '../models/PostLock.ts'
import type { Post as PostType, Request } from '../types/index.ts'

/** A lock as the client sees it — with "is it mine" worked out, and the timings. */
export function describeLock(lock: PostLockState | null, userId: number) {
  return {
    locked: Boolean(lock),
    mine: Boolean(lock && lock.user_id === userId),
    user_id: lock?.user_id ?? null,
    user_name: lock?.user_name ?? null,
    locked_at: lock?.locked_at ?? null,
    expires_at: lock?.expires_at ?? null,
    heartbeat_ms: LOCK_HEARTBEAT_MS,
    ttl_ms: LOCK_TTL_MS
  }
}

/**
 * Why this write must not go ahead, or null if it may.
 *
 * Called by every PostController action that changes a post's text (update,
 * autosave, restoring a revision). A person holding a live lock on the post,
 * other than the caller, blocks it with a 409 naming them.
 *
 * - A signed-in caller may send `take_over: true` with the save to take the
 *   lock as part of it — the "save anyway" button.
 * - An API token cannot. A program overwriting what a person has open in
 *   front of them is the exact accident the lock exists to stop, and a script
 *   can retry after the lock lapses (two minutes after the editor closes)
 *   where a person cannot get their typing back.
 */
export async function lockConflict(
  req: Request,
  post: PostType
): Promise<{ error: string; lock: ReturnType<typeof describeLock> } | null> {
  const takeOver = !req.apiToken && (req.body as { take_over?: unknown } | undefined)?.take_over === true

  if (takeOver) {
    await PostLock.acquire(post.id, req.userId!, { takeOver: true })
    return null
  }

  const lock = await PostLock.blocking(post.id, req.userId!)
  if (!lock) return null

  return {
    error: `${lock.user_name || 'Someone else'} is editing this post. Your changes were not saved.`,
    lock: describeLock(lock, req.userId!)
  }
}
