import { validate, rules } from '@basicbenframework/core/validation'
import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { escapeHtml } from '@basicbenframework/core/content'
import { Comment } from '../models/Comment.ts'
import { Settings } from '../models/Settings.ts'
import { Post } from '../models/Post.ts'
import { can } from '@basicbenframework/core/auth/permissions'
import { paginationFrom, meta } from '../models/pagination.ts'
import {
  MAX_DEPTH, HONEYPOT_FIELD, COMMENT_STATUSES,
  isCommentStatus, issueFormToken, readUnsubscribeToken,
  type CommentStatus
} from '../services/comment-guard.ts'
import { notifyParentOfReply, NOTIFY_AUDIENCES } from '../services/comment-mail.ts'
import { inBackground } from '../services/background.ts'
import { submitComment, commentSettings } from '../services/comments.ts'
import type { Request, Response, Comment as CommentType } from '../types/index.ts'

/** The most comments one bulk action may touch: a page and then some. */
const MAX_BULK = 200

/** The blocklist setting's size cap. Thousands of entries, not a megabyte of text. */
const MAX_BLOCKLIST_LENGTH = 20_000

/**
 * What the commenter is told about the comment they just posted.
 *
 * Built field by field: the stored row carries their address and IP, and
 * nothing else in this response needs either. Spam is reported as pending —
 * telling a bot which of its tricks was caught is telling it what to change.
 */
function submitted(comment: CommentType) {
  const status = comment.status === 'approved' ? 'approved' : 'pending'
  return {
    id: comment.id,
    post_id: comment.post_id,
    parent_id: comment.parent_id ?? null,
    author_name: comment.author_name ?? null,
    content: comment.content,
    created_at: comment.created_at,
    approved: status === 'approved',
    status
  }
}

/** The ids in a request body, as positive integers, deduplicated and capped. */
function idsFrom(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null
  const ids = [...new Set(value.map(Number).filter(id => Number.isInteger(id) && id > 0))]
  return ids.length && ids.length <= MAX_BULK ? ids : null
}

/** Everything that should follow a comment becoming approved. */
async function afterApproved(changed: CommentType[], userId?: number) {
  for (const comment of changed) {
    await hooks.fire(CMS_HOOKS.COMMENT_APPROVED, { comment, userId })
    if (comment.parent_id) {
      inBackground('comments: reply notification', () => notifyParentOfReply(Number(comment.id)))
    }
  }
}

/** A bare page for the unsubscribe link, which is opened from a mail client, not the app. */
function page(res: Response, status: number, title: string, body: string) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  // Never cached, and never indexed: the URL carries a token.
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Robots-Tag', 'noindex')
  res.status(status).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 48px auto; padding: 0 16px; color: #111; line-height: 1.5;">
<h1 style="font-size: 20px;">${escapeHtml(title)}</h1>
${body}
</body></html>`)
}

export const CommentController = {
  /**
   * The moderation list: one status, one page, and the count behind every tab.
   *
   * `?status=` is pending, approved, spam, trash or all (pending and approved
   * together). It used to return every comment ever written, in one response.
   */
  async index(req: Request, res: Response) {
    const query = (req.query ?? {}) as Record<string, string>
    const status = query.status === undefined || query.status === 'all'
      ? 'all'
      : isCommentStatus(query.status) ? query.status : null
    if (!status) {
      return res.json({ errors: { status: [`Must be one of: all, ${COMMENT_STATUSES.join(', ')}`] } }, 422)
    }

    const { page, perPage, offset } = paginationFrom(query)
    const [{ comments, total }, counts] = await Promise.all([
      Comment.list({ status, limit: perPage, offset }),
      Comment.counts()
    ])

    res.json({ comments, counts, meta: meta(page, perPage, total) })
  },

  async pending(req: Request, res: Response) {
    const comments = await Comment.findPending()
    const count = await Comment.countPending()
    res.json({ comments, count })
  },

  /**
   * A post's comments.
   *
   * For readers, the approved comments as a tree — see
   * `Comment.findPublicByPostId` for the shape and order — plus `form`, what a
   * comment form needs to post back: whether comments are open, the signed
   * timestamp, the honeypot's name and how deep replies may go. A form that
   * ignores `form` still works; its comments are held for moderation.
   */
  async byPost(req: Request, res: Response) {
    const postId = parseInt(req.params.postId)

    // The whole thread — the moderation queue and the commenters' addresses —
    // is for moderators. `?all=true` used to unlock it for anyone who asked.
    if (req.query.all === 'true' && can(req.user, 'comment.moderate')) {
      const comments = await Comment.findByPostId(postId, false)
      return res.json({ comments })
    }

    // A draft's comments are as unpublished as the draft.
    if (!(await Post.findPublishedById(postId))) {
      return res.json({ error: 'Post not found' }, 404)
    }

    const comments = await Comment.findPublicByPostId(postId)
    res.json({
      comments,
      form: {
        open: await Settings.getAllowComments(),
        token: issueFormToken(postId),
        honeypot: HONEYPOT_FIELD,
        max_depth: MAX_DEPTH
      }
    })
  },

  async show(req: Request, res: Response) {
    const comment = await Comment.find(parseInt(req.params.id))
    if (!comment) {
      return res.json({ error: 'Comment not found' }, 404)
    }
    res.json({ comment })
  },

  async store(req: Request, res: Response) {
    const outcome = await submitComment(req, parseInt(req.params.postId))
    if (!outcome.ok) return res.json(outcome.body, outcome.status)

    res.json({
      comment: submitted(outcome.comment),
      message: outcome.status === 'approved' ? 'Comment posted.' : 'Your comment is awaiting moderation.'
    }, 201)
  },

  async update(req: Request, res: Response) {
    const comment = await Comment.find(parseInt(req.params.id))
    if (!comment) {
      return res.json({ error: 'Comment not found' }, 404)
    }

    const result = await validate(req.body, {
      content: [rules.required, rules.string, rules.min(3), rules.max(2000)]
    })

    if (result.fails()) {
      return res.json({ errors: result.errors }, 422)
    }

    const { content } = req.body as { content: string }
    const updated = await Comment.update(parseInt(req.params.id), { content })
    res.json({ comment: updated })
  },

  async approve(req: Request, res: Response) {
    const id = parseInt(req.params.id)
    const comment = await Comment.find(id)
    if (!comment) {
      return res.json({ error: 'Comment not found' }, 404)
    }

    const changed = await Comment.setStatus([id], 'approved')
    await afterApproved(changed, req.userId)

    res.json({ comment: await Comment.find(id) })
  },

  /** Move one comment to a status: approve, unapprove, spam, not spam, trash, restore. */
  async setStatus(req: Request, res: Response) {
    const id = parseInt(req.params.id)
    const status = (req.body as { status?: unknown })?.status
    if (!isCommentStatus(status)) {
      return res.json({ errors: { status: [`Must be one of: ${COMMENT_STATUSES.join(', ')}`] } }, 422)
    }

    if (!(await Comment.find(id))) {
      return res.json({ error: 'Comment not found' }, 404)
    }

    const changed = await Comment.setStatus([id], status)
    if (status === 'approved') await afterApproved(changed, req.userId)

    res.json({ comment: await Comment.find(id) })
  },

  /**
   * One action over many comments: `approve`, `pending`, `spam`, `trash` or
   * `delete` (for good). Up to MAX_BULK ids at once.
   */
  async bulk(req: Request, res: Response) {
    const { ids: rawIds, action } = (req.body ?? {}) as { ids?: unknown; action?: unknown }
    const ids = idsFrom(rawIds)
    if (!ids) {
      return res.json({ errors: { ids: [`Give between 1 and ${MAX_BULK} comment ids`] } }, 422)
    }

    if (action === 'delete') {
      let deleted = 0
      for (const id of ids) {
        const comment = await Comment.find(id)
        if (!comment) continue
        await Comment.delete(id)
        await hooks.fire(CMS_HOOKS.COMMENT_DELETED, { comment, userId: req.userId })
        deleted++
      }
      return res.json({ affected: deleted })
    }

    const status: CommentStatus | null = action === 'approve' ? 'approved' : isCommentStatus(action) ? action : null
    if (!status) {
      return res.json({ errors: { action: ['Must be one of: approve, pending, spam, trash, delete'] } }, 422)
    }

    const changed = await Comment.setStatus(ids, status)
    if (status === 'approved') await afterApproved(changed, req.userId)

    res.json({ affected: changed.length })
  },

  /** Empty the spam folder or the trash, for good. */
  async empty(req: Request, res: Response) {
    const status = (req.body as { status?: unknown })?.status
    if (status !== 'spam' && status !== 'trash') {
      return res.json({ errors: { status: ['Must be spam or trash'] } }, 422)
    }

    // Not fired per comment: COMMENT_DELETED listeners are for a person's
    // decision about a comment, and a spam folder is thousands of bots.
    const deleted = await Comment.deleteByStatus(status)
    res.json({ affected: deleted })
  },

  /**
   * Delete a comment: to the trash first, then for good.
   *
   * A comment already in the spam or the trash, or a request with
   * `?force=true`, is deleted permanently; anything else is trashed, so one
   * misclick in a moderation queue can be undone.
   */
  async destroy(req: Request, res: Response) {
    const id = parseInt(req.params.id)
    const comment = await Comment.find(id)
    if (!comment) {
      return res.json({ error: 'Comment not found' }, 404)
    }

    const permanent = req.query?.force === 'true' || comment.status === 'trash' || comment.status === 'spam'
    if (!permanent) {
      await Comment.setStatus([id], 'trash')
      return res.json({ message: 'Comment moved to trash', comment: await Comment.find(id) })
    }

    await Comment.delete(id)

    await hooks.fire(CMS_HOOKS.COMMENT_DELETED, { comment, userId: req.userId })

    res.json({ message: 'Comment deleted' })
  },

  /**
   * The comment settings this page owns: the blocklist, the link limit and
   * who hears about comments awaiting moderation.
   *
   * Moderators may read them — the blocklist is what explains why a comment
   * was caught — but changing them is site configuration.
   */
  async settings(req: Request, res: Response) {
    res.json({
      settings: await commentSettings(),
      can_manage: can(req.user, 'settings.manage')
    })
  },

  async updateSettings(req: Request, res: Response) {
    const body = (req.body ?? {}) as Record<string, unknown>
    const errors: Record<string, string[]> = {}

    if (body.comment_blocklist !== undefined) {
      if (typeof body.comment_blocklist !== 'string' || body.comment_blocklist.length > MAX_BLOCKLIST_LENGTH) {
        errors.comment_blocklist = [`Must be text of at most ${MAX_BLOCKLIST_LENGTH} characters`]
      }
    }
    if (body.comment_max_links !== undefined) {
      const n = Number(body.comment_max_links)
      if (!Number.isInteger(n) || n < 0 || n > 100) errors.comment_max_links = ['Must be a whole number from 0 to 100']
    }
    if (body.comment_notify !== undefined && !(NOTIFY_AUDIENCES as unknown[]).includes(body.comment_notify)) {
      errors.comment_notify = [`Must be one of: ${NOTIFY_AUDIENCES.join(', ')}`]
    }

    if (Object.keys(errors).length) return res.json({ errors }, 422)

    if (body.comment_blocklist !== undefined) {
      // Settings.get reads an empty value as absent, which is what an empty
      // blocklist means anyway.
      await Settings.set('comment_blocklist', String(body.comment_blocklist), 'discussion')
    }
    if (body.comment_max_links !== undefined) {
      await Settings.set('comment_max_links', Number(body.comment_max_links), 'discussion')
    }
    if (body.comment_notify !== undefined) {
      await Settings.set('comment_notify', String(body.comment_notify), 'discussion')
    }

    res.json({ settings: await commentSettings() })
  },

  /**
   * The unsubscribe link from a reply notification: a confirmation page.
   *
   * GET only shows a button. Mail scanners and link previewers open every
   * link in a message, and a GET that unsubscribed would turn notifications
   * off before the reader saw them.
   */
  async unsubscribePage(req: Request, res: Response) {
    const token = String(req.query?.token ?? '')
    if (!readUnsubscribeToken(token)) {
      return page(res, 400, 'This link is not valid', '<p>It may have been copied incompletely. Nothing has changed.</p>')
    }

    return page(res, 200, 'Stop reply emails?',
      `<p>You will no longer be emailed when someone replies to this comment.</p>
<form method="post" action="/api/comments/unsubscribe?token=${encodeURIComponent(token)}">
<button type="submit" style="background: #111; color: #fff; border: 0; padding: 10px 20px; border-radius: 6px; font-size: 15px; cursor: pointer;">Stop emails</button>
</form>`)
  },

  /**
   * Turn reply emails off for one comment.
   *
   * Also the RFC 8058 one-click target, which a mail client POSTs to with
   * `List-Unsubscribe=One-Click` and reads only the status of. Safe without
   * a session or CSRF token: the signed link is the authority, and the only
   * thing it can do is stop mail.
   */
  async unsubscribe(req: Request, res: Response) {
    const id = readUnsubscribeToken(req.query?.token ?? (req.body as { token?: unknown })?.token)
    if (!id) {
      return page(res, 400, 'This link is not valid', '<p>It may have been copied incompletely. Nothing has changed.</p>')
    }

    // A deleted comment has nothing left to notify about; the answer is the same.
    await Comment.unsubscribe(id)
    return page(res, 200, 'Done', '<p>You will no longer be emailed about replies to this comment.</p>')
  }
}
