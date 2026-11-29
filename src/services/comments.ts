/**
 * Posting a comment: everything between the request arriving and the row
 * existing. Whether comments are open, validation, where a reply may hang, the
 * spam checks and moderation, the `comment.creating` filter, and the
 * notifications that follow. CommentController.store turns the outcome into a
 * response.
 */

import { validate, rules } from '@basicbenframework/core/validation'
import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { can } from '@basicbenframework/core/auth/permissions'
import { Comment } from '../models/Comment.ts'
import { Settings } from '../models/Settings.ts'
import { Post } from '../models/Post.ts'
import { clientIp } from '../middleware/rate-limits.ts'
import { guardWrite } from './write-hooks.ts'
import {
  MAX_DEPTH, HONEYPOT_FIELD, DEFAULT_MAX_LINKS,
  isCommentStatus, parseBlocklist, assess,
  type CommentStatus
} from './comment-guard.ts'
import { notifyAwaitingModeration, notifyParentOfReply, notifyAudience } from './comment-mail.ts'
import { inBackground } from './background.ts'
import type { Request, Comment as CommentType } from '../types/index.ts'

/** The moderation settings, with their defaults filled in. */
export async function commentSettings() {
  const maxLinks = Number.parseInt((await Settings.get('comment_max_links')) ?? '', 10)
  return {
    comment_blocklist: (await Settings.get('comment_blocklist')) ?? '',
    comment_max_links: Number.isInteger(maxLinks) && maxLinks >= 0 ? maxLinks : DEFAULT_MAX_LINKS,
    comment_notify: await notifyAudience()
  }
}

export type CommentOutcome =
  | { ok: true; comment: CommentType; status: CommentStatus }
  | { ok: false; status: number; body: Record<string, unknown> }

/**
 * Post a comment on `postId` for this request, signed in or not.
 *
 * Refusals come back as the status and body to answer with; nothing has
 * been written when one does.
 */
export async function submitComment(req: Request, postId: number): Promise<CommentOutcome> {
  // Check if comments are allowed
  const allowComments = await Settings.getAllowComments()
  if (!allowComments) {
    return { ok: false, status: 403, body: { error: 'Comments are disabled' } }
  }

  const requiresAuth = !req.userId
  const validationRules: Record<string, unknown[]> = {
    content: [rules.required, rules.string, rules.min(3), rules.max(2000)]
  }

  // If not authenticated, require author info
  if (requiresAuth) {
    validationRules.author_name = [rules.required, rules.string, rules.min(2), rules.max(100)]
    validationRules.author_email = [rules.required, rules.email]
  }

  const result = await validate(req.body, validationRules)

  if (result.fails()) {
    return { ok: false, status: 422, body: { errors: result.errors } }
  }

  const body = req.body as Record<string, unknown>
  const { content, author_name, author_email } = body as {
    content: string
    author_name?: string
    author_email?: string
  }
  // A checkbox arrives as true, "true", "on" or "1" depending on the form.
  const notifyReplies = [true, 'true', 'on', '1', 1].includes(body.notify_replies as never)

  // Only a published post takes comments; otherwise anyone could attach text
  // to a draft by guessing its id.
  const post = await Post.findPublishedById(postId)
  if (!post) {
    return { ok: false, status: 404, body: { error: 'Post not found' } }
  }

  // A reply must answer a comment on the same post, or a thread could be
  // stitched together across posts; must answer one readers can see, or a
  // reply could be hung on a pending comment to fish for whether it exists;
  // and must not nest deeper than the page will draw.
  let parent_id: number | undefined
  const requestedParent = body.parent_id
  if (requestedParent !== undefined && requestedParent !== null && requestedParent !== '') {
    const parent = await Comment.find(Number(requestedParent))
    // Not approved gets the same answer as missing, for the reason above.
    if (!parent || Number(parent.post_id) !== postId || parent.status !== 'approved') {
      return { ok: false, status: 422, body: { errors: { parent_id: ['That comment does not exist on this post'] } } }
    }
    if ((await Comment.depthOf(parent)) >= MAX_DEPTH) {
      return { ok: false, status: 422, body: { errors: { parent_id: [`Replies can only nest ${MAX_DEPTH} levels deep`] } } }
    }
    parent_id = Number(parent.id)
  }

  if (req.userId && !can(req.user, 'comment.create')) {
    return { ok: false, status: 403, body: { error: 'You do not have permission to comment.' } }
  }

  // Check if moderation is enabled
  const moderateComments = await Settings.getModerateComments()

  // The spam checks. A moderator is exempt from all of them — they would
  // only be marking their own words as spam to approve again — and any
  // other signed-in commenter skips the bot checks but not the blocklist.
  const ip = clientIp(req)
  const settings = await commentSettings()
  const verdict = can(req.user, 'comment.moderate')
    ? { status: null, reason: null }
    : assess({
      submission: { content, name: author_name, email: author_email, ip },
      honeypot: body[HONEYPOT_FIELD],
      formToken: body.form_token,
      postId,
      blocklist: parseBlocklist(settings.comment_blocklist),
      maxLinks: settings.comment_max_links,
      trusted: !!req.userId
    })

  // Auto-approve if moderation is off or user is logged in — unless a check
  // objected, which always wins.
  const initialStatus: CommentStatus = verdict.status ?? (!moderateComments || !!req.userId ? 'approved' : 'pending')
  const initialApproved = initialStatus === 'approved'

  // A filter, so a spam check can reject a comment or force it into
  // moderation before it is ever stored.
  const creating = await guardWrite(CMS_HOOKS.COMMENT_CREATING, {
    post_id: postId,
    user_id: req.userId,
    parent_id,
    author_name: req.userId ? undefined : author_name,
    author_email: req.userId ? undefined : author_email,
    content,
    approved: initialApproved,
    status: initialStatus,
    held_reason: verdict.reason,
    author_ip: ip || null,
    notify_replies: notifyReplies
  }, { req }, { refused: 'Comment rejected.', showErrors: false })

  // A public write: a listener that throws gets a generic refusal, never
  // its own error message.
  if (!creating.ok) return { ok: false, status: creating.status, body: { error: creating.error } }
  const draft = creating.value

  // Listeners written before `status` existed set `approved`. Whichever of
  // the two a listener changed is the one it meant.
  const finalStatus: CommentStatus = isCommentStatus(draft.status) && draft.status !== initialStatus
    ? draft.status
    : Boolean(draft.approved) !== initialApproved
      ? (draft.approved ? 'approved' : 'pending')
      : initialStatus

  const comment = await Comment.create({ ...draft, status: finalStatus })

  await hooks.fire(CMS_HOOKS.COMMENT_CREATED, { comment, userId: req.userId })

  // After the row exists and the response is decided; never awaited.
  if (finalStatus === 'pending') {
    inBackground('comments: moderation notice', () => notifyAwaitingModeration(comment, post))
  }
  if (finalStatus === 'approved' && parent_id) {
    inBackground('comments: reply notification', () => notifyParentOfReply(Number(comment.id)))
  }

  return { ok: true, comment, status: finalStatus }
}
