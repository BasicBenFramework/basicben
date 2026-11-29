import { can } from '@basicbenframework/core/auth/permissions'
import { Post } from '../models/Post.ts'
import { PostLock } from '../models/PostLock.ts'
import { describeLock } from '../services/post-locks.ts'
import type { Post as PostType, Request, Response } from '../types/index.ts'

/**
 * The editor's lock on a post: take it, keep it, give it back.
 *
 * Session-only (see the routes): a lock is "a person has this open", which a
 * program does not. An API token never holds or takes over a lock; its writes
 * are refused while a person holds one — see `lockConflict` in services/post-locks.ts.
 */
export const PostLockController = {
  /** Who, if anyone, is editing this post. */
  async show(req: Request, res: Response) {
    const post = await editable(req)
    if (!post) return res.json({ error: 'Post not found' }, 404)

    res.json({ lock: describeLock(await PostLock.current(post.id), req.userId!) })
  },

  /**
   * Acquire or refresh — the editor's heartbeat.
   *
   * `take_over: true` takes the lock from whoever holds it. Anyone who may
   * edit the post may do that, as in WordPress: the lock is a warning that
   * someone is there, not a permission. A 409 means the lock is held by
   * someone else and nothing changed; the body says who, so the editor can
   * offer the take-over.
   */
  async acquire(req: Request, res: Response) {
    const post = await editable(req)
    if (!post) return res.json({ error: 'Post not found' }, 404)

    const takeOver = (req.body as { take_over?: unknown } | undefined)?.take_over === true
    const { acquired, lock } = await PostLock.acquire(post.id, req.userId!, { takeOver })

    if (!acquired) {
      return res.json({ error: `${lock?.user_name || 'Someone else'} is editing this post.`, lock: describeLock(lock, req.userId!) }, 409)
    }

    res.json({ lock: describeLock(lock, req.userId!) })
  },

  /**
   * Let go, on leaving the editor.
   *
   * Sent with `fetch(..., { keepalive: true })` as the page unloads rather than
   * `navigator.sendBeacon`, because a beacon cannot carry the Authorization
   * header this API authenticates with. Always 200: there is nothing useful a
   * closing page could do with a failure, and a stale lock expires anyway.
   */
  async release(req: Request, res: Response) {
    const post = await editable(req)
    if (post) await PostLock.release(post.id, req.userId!)
    res.json({ released: true })
  }
}

/** The post, if this request may edit it — the same rule PostController uses. */
async function editable(req: Request): Promise<PostType | null> {
  const post = await Post.find(parseInt(req.params.id))
  if (!post || !can(req.user, 'post.edit', post)) return null
  return post
}
