/**
 * The post write path's rules, below the HTTP layer: which fields a save may
 * set, what publishing state it asks for and whether the caller may, and
 * trashing, restoring and bulk status changes. PostController authorizes the
 * request and shapes the response; this decides what is written.
 *
 * Hooks fire from here and from the controller so an app can take part in the
 * content lifecycle; see PostController.
 */

import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { can } from '@basicbenframework/core/auth/permissions'
import { Post } from '../models/Post.ts'
import { POST_STATUSES, toStoredTimestamp, type PostStatus } from '../models/visibility.ts'
import { seoFields, privateFlag } from './seo-fields.ts'
import { accessLevels } from './access.ts'
import { guardWrite } from './write-hooks.ts'
import type { Post as PostType, Request } from '../types/index.ts'

/**
 * The fields the editor sends and the post row stores.
 *
 * Everything but title, content and published used to be dropped here: the SEO
 * panel, the excerpt and the featured image were all accepted by the API and
 * written nowhere. Absent keys stay absent so a caller changing one field does
 * not blank the rest; a blank slug or excerpt is a request to derive one, which
 * the model does.
 *
 * Publishing state — `status`, `published`, `publish_at` — is not here; see
 * `resolvePublishing`, which also decides who may change it.
 */
export function editableFields(body: unknown, existing: { visibility?: unknown } | null):
  | { values: Record<string, unknown> }
  | { errors: Record<string, string[]> } {
  const payload = (body ?? {}) as Record<string, unknown>
  const fields: Record<string, unknown> = {}
  const errors: Record<string, string[]> = {}

  for (const key of ['title', 'content', 'slug', 'excerpt', 'meta_title', 'meta_description']) {
    if (key in payload) fields[key] = payload[key]
  }

  // An id or nothing. The empty string an unset <select> sends would otherwise
  // become a foreign key of '' and fail the write.
  if ('featured_image' in payload) {
    const id = Number(payload.featured_image)
    fields.featured_image = Number.isInteger(id) && id > 0 ? id : null
  }

  const seo = seoFields(payload)
  if ('errors' in seo) Object.assign(errors, seo.errors)
  else Object.assign(fields, seo.values)

  // Private: published for the people who can edit it, hidden from every
  // public surface. See migration 043 and `livePost`.
  if ('is_private' in payload) fields.is_private = privateFlag(payload.is_private)

  // Who may read the body: `public` or a level the access policy offers. The
  // level the post already has is always accepted, so a post saved under a
  // feature that has since been removed can still be edited without being
  // made public by accident.
  if ('visibility' in payload) {
    const levels = accessLevels()
    const value = payload.visibility
    if (typeof value === 'string' && (levels.includes(value) || value === existing?.visibility)) fields.visibility = value
    else errors.visibility = [`Must be one of ${levels.join(', ')}`]
  }

  return Object.keys(errors).length ? { errors } : { values: fields }
}

/**
 * Work out the publishing state a request asks for, and whether it may.
 *
 * Accepts `status` (`draft`, `pending`, `published`) and, for clients written
 * before it existed, the old `published` boolean. `publish_at` in the future
 * on a published post is a schedule: the post is stored as published and the
 * public site starts showing it when the time comes.
 *
 * `existing` is null on create. On update, absent keys leave the state alone.
 */
export function resolvePublishing(
  req: Request,
  existing: PostType | null
): { values: Record<string, unknown> } | { error: string; status: number } {
  const body = (req.body ?? {}) as { status?: unknown; published?: unknown; publish_at?: unknown }

  let status: PostStatus | undefined
  if (typeof body.status === 'string') {
    if (!(POST_STATUSES as readonly string[]).includes(body.status)) {
      return { error: `status must be one of ${POST_STATUSES.join(', ')}`, status: 422 }
    }
    status = body.status as PostStatus
  } else if (body.published !== undefined) {
    status = body.published ? 'published' : 'draft'
  }

  let publishAt: string | null | undefined
  if ('publish_at' in body) {
    try {
      publishAt = toStoredTimestamp(body.publish_at)
    } catch {
      return { error: 'publish_at is not a valid date', status: 422 }
    }
  }

  const values: Record<string, unknown> = {}
  const wasPublished = Boolean(existing?.published)
  const finalStatus = status ?? (existing ? undefined : 'draft')

  if (finalStatus === 'published' && !wasPublished && !can(req.user, 'post.publish')) {
    return { error: 'You do not have permission to publish posts.', status: 403 }
  }

  if (finalStatus !== undefined) {
    values.status = finalStatus
    values.published = finalStatus === 'published' ? 1 : 0
  }

  if (publishAt !== undefined) values.publish_at = publishAt

  // Going live with no date given means now. A post that was already live
  // keeps the date it went live, so republishing does not reorder the blog.
  const goingLive = finalStatus === 'published' && !wasPublished
  if (goingLive && !values.publish_at) values.publish_at = new Date().toISOString()

  // Webhooks hear about a live post when it is saved; a scheduled one is told
  // by the publish-due tick when its time arrives.
  const effectiveStatus = finalStatus ?? (wasPublished ? 'published' : existing?.status)
  const effectiveAt = (values.publish_at ?? existing?.publish_at ?? null) as string | null
  if (effectiveStatus === 'published' && (goingLive || 'publish_at' in values)) {
    values.live_notified = effectiveAt && new Date(effectiveAt).getTime() > Date.now() ? 0 : 1
  }

  return { values }
}

/** Trash a post, or delete it for good if it is already in the trash. */
export async function removePost(
  req: Request,
  post: PostType
): Promise<{ message: string; trashed: boolean } | { error: string; status: number }> {
  // Seeing a post is not the same as being allowed to remove it.
  if (!can(req.user, 'post.delete', post)) {
    return { error: 'You do not have permission to delete this post.', status: 403 }
  }

  const permanent = Boolean(post.deleted_at)

  const intent = await guardWrite(CMS_HOOKS.POST_DELETING, { post, cancel: false, permanent }, { req }, { refused: 'Deletion rejected.' })
  if (!intent.ok) return { error: intent.error, status: intent.status }

  if (permanent) {
    await Post.delete(post.id)
  } else {
    await Post.trash(post.id)
  }

  // Fired on trashing: that is when the post leaves the public site, which is
  // what a webhook consumer needs to hear.
  await hooks.fire(CMS_HOOKS.POST_DELETED, { post, userId: req.userId, permanent })

  return permanent
    ? { message: 'Post deleted permanently', trashed: false }
    : { message: 'Post moved to the trash', trashed: true }
}

export async function restorePost(req: Request, post: PostType): Promise<{ ok: true } | { error: string; status: number }> {
  if (!post.deleted_at) return { error: 'This post is not in the trash.', status: 409 }
  if (!can(req.user, 'post.delete', post)) {
    return { error: 'You do not have permission to restore this post.', status: 403 }
  }

  await Post.restore(post.id)
  const restored = await Post.find(post.id)
  await hooks.fire(CMS_HOOKS.POST_UPDATED, { post: restored, previous: post, userId: req.userId })
  return { ok: true }
}

/** Publish or unpublish one post, for bulk actions. */
export async function setStatus(
  req: Request,
  post: PostType,
  status: PostStatus
): Promise<{ ok: true } | { error: string; status: number }> {
  if (post.deleted_at) return { error: 'Restore it from the trash first.', status: 409 }
  if (!can(req.user, 'post.publish')) {
    return { error: 'You do not have permission to publish posts.', status: 403 }
  }

  const original = req.body
  ;(req as { body: unknown }).body = { status }
  const publishing = resolvePublishing(req, post)
  ;(req as { body: unknown }).body = original
  if ('error' in publishing) return publishing

  const updated = await Post.update(post.id, publishing.values)
  await hooks.fire(CMS_HOOKS.POST_UPDATED, { post: updated, previous: post, userId: req.userId })
  return { ok: true }
}

/**
 * Persist the category and tag selection that comes with a post.
 *
 * Absent keys leave the existing selection alone, so a caller that only wants
 * to change a title does not have to resend the taxonomy to keep it. An empty
 * array is a real instruction and clears it.
 */
export async function saveTaxonomy(postId: number, body: unknown) {
  const payload = (body ?? {}) as { category_ids?: unknown; tags?: unknown; tag_ids?: unknown }

  if (Array.isArray(payload.category_ids)) {
    await Post.syncCategories(postId, payload.category_ids as number[])
  }

  // The editor has always called this one `tags`; `tag_ids` is accepted too so
  // the two halves of the pair are named alike from outside.
  const tags = Array.isArray(payload.tag_ids) ? payload.tag_ids : payload.tags

  if (Array.isArray(tags)) {
    await Post.syncTags(postId, tags as number[])
  }
}
