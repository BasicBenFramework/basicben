import { validate, rules } from '@basicbenframework/core/validation'
import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { can } from '@basicbenframework/core/auth/permissions'
import { Post } from '../models/Post.ts'
import type { Post as PostType, Request, Response } from '../types/index.ts'
import { paginationFrom, meta } from '../models/pagination.ts'
import { PostRevision } from '../models/PostRevision.ts'
import { worthAutosaving, validAutosaveKey } from '../helpers/autosave.ts'
import { LISTING_FILTERS, type ListingFilter } from '../models/Post.ts'
import { lockConflict } from '../services/post-locks.ts'
import { editableFields, resolvePublishing, removePost, restorePost, setStatus, saveTaxonomy } from '../services/posts.ts'
import { redirectIfSlugChanged, releasePath } from '../services/redirects.ts'
import { postPath } from '../models/content-paths.ts'
import { withholdBody } from '../services/gating.ts'
import { viewerOf } from '../services/access.ts'
import { guardWrite } from '../services/write-hooks.ts'
import { typeAndFields, saveTerms, publicPathOf, editorExtras } from '../services/content-model.ts'

/**
 * Hooks fire from here so an app can take part in the content lifecycle.
 *
 * The `*.creating` and `*.updating` hooks are **filters**: a listener receives
 * the data and returns it, possibly changed, or returns `{ cancel: true }` to
 * refuse the write. The `*.created`, `*.updated` and `*.deleted` hooks are
 * notifications — the write has happened and their return value is ignored.
 *
 * These live in the controller rather than the model because models here are
 * hand-written plain objects with no base class to hang a lifecycle on. The
 * cost is that an app which rewrites a controller has to keep the calls.
 */
export const PostController = {
  async index(req: Request, res: Response) {
    const { page, perPage, offset } = paginationFrom(req.query as Record<string, string>)

    // An editor or an admin sees the whole site; an author sees their own work.
    // The listing was scoped to the signed-in user unconditionally, so the
    // people with `post.edit` — the ones responsible for everyone else's posts
    // — could not see a single one of them.
    const query = req.query as Record<string, string | undefined>
    const filter = (LISTING_FILTERS as readonly string[]).includes(query.status ?? '')
      ? (query.status as ListingFilter)
      : 'all'
    const search = query.search?.trim().slice(0, 200) || undefined
    const userId = can(req.user, 'post.edit') ? undefined : req.userId
    // One content type at a time, `post` unless asked: the Posts screen and
    // every client written before content types existed see only posts.
    // `?type=any` lists every type.
    const type = query.type === 'any' ? undefined : (query.type?.trim() || 'post')

    const { posts, total } = await Post.paginate({ perPage, offset, userId, filter, search, type })

    // `posts` stays where it was so nothing reading this breaks; `meta` is
    // added alongside, in the same shape /api/v1 uses. `counts` sizes the
    // status tabs.
    res.json({ posts, meta: meta(page, perPage, total), counts: await Post.counts(userId, type) })
  },

  async show(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    // The editor needs the current selection to check the right boxes, and a
    // post has many of each now.
    const taxonomy = await Post.taxonomy(post.id)

    // An autosave newer than the post is work the author has not saved —
    // a closed tab, a crash. The editor offers it back rather than losing it.
    const autosave = await PostRevision.pendingAutosave(post.id, req.userId!, String(post.updated_at ?? post.created_at))

    res.json({
      post: { ...post, category_ids: taxonomy.categories, tag_ids: taxonomy.tags, ...(await editorExtras(post)) },
      autosave: autosave ?? null
    })
  },

  async store(req: Request, res: Response) {
    const result = await validate(req.body, {
      title: [rules.required, rules.string, rules.min(3), rules.max(200)],
      content: [rules.required, rules.string, rules.min(10)]
    })

    if (result.fails()) {
      return res.json({ errors: result.errors }, 422)
    }

    const fields = editableFields(req.body, null)
    if ('errors' in fields) return res.json({ errors: fields.errors }, 422)

    // Content type and custom fields; see services/content-model.ts.
    const typed = await typeAndFields(req.body, null)
    if ('errors' in typed) return res.json({ errors: typed.errors }, 422)
    Object.assign(fields.values, typed.values)

    const publishing = resolvePublishing(req, null)
    if ('error' in publishing) return res.json({ error: publishing.error }, publishing.status)

    const creating = await guardWrite<any>(CMS_HOOKS.POST_CREATING, {
      // Attribution. Anyone may write as themselves; assigning a post to
      // someone else is `post.edit`, the same capability that lets you edit
      // their work — the WordPress rule, where only an editor can hand a post
      // to another author.
      user_id: authorFor(req),
      ...fields.values,
      ...publishing.values
    }, { req }, { refused: 'Post rejected.' })

    if (!creating.ok) return res.json({ error: creating.error }, creating.status)
    const draft = creating.value

    // Checked again after the filter, so a listener cannot publish on behalf
    // of someone who may not. Publishing is its own capability: a contributor
    // writes drafts and submits them for review; someone with `post.publish`
    // puts them live.
    if (draft?.published && !can(req.user, 'post.publish')) {
      return res.json({ error: 'You do not have permission to publish posts.' }, 403)
    }

    const post = await Post.create(draft)

    // A live post on a path an old redirect still claims would never be
    // reached; pages release their path the same way.
    if (post?.published && post.slug) await releasePath(await publicPathOf(post))

    // Categories and tags were accepted by the editor and dropped here — the
    // request carried them, nothing read them, and the selection silently did
    // nothing. They are persisted separately from the post row because both
    // are many-to-many.
    await saveTaxonomy(post.id, req.body)
    await saveTerms(post.id, req.body)

    await hooks.fire(CMS_HOOKS.POST_CREATED, { post, userId: req.userId })

    res.json({ post }, 201)
  },

  async update(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    const result = await validate(req.body, {
      title: [rules.required, rules.string, rules.min(3), rules.max(200)],
      content: [rules.required, rules.string, rules.min(10)]
    })

    if (result.fails()) {
      return res.json({ errors: result.errors }, 422)
    }

    // Once a post is live, changing it is changing the site. A contributor may
    // edit their own drafts and nothing that is published, which is the
    // WordPress rule.
    if (post.published && !can(req.user, 'post.publish')) {
      return res.json({ error: 'You do not have permission to edit a published post.' }, 403)
    }

    if (post.deleted_at) {
      return res.json({ error: 'Restore this post from the trash before editing it.' }, 409)
    }

    // Someone else has it open in the editor; see PostLockController.
    const locked = await lockConflict(req, post)
    if (locked) return res.json(locked, 409)

    const reassigned = authorFor(req, post.user_id)

    const fields = editableFields(req.body, post)
    if ('errors' in fields) return res.json({ errors: fields.errors }, 422)

    const typed = await typeAndFields(req.body, post)
    if ('errors' in typed) return res.json({ errors: typed.errors }, 422)
    Object.assign(fields.values, typed.values)

    // Absent means "leave it as it is". Coercing an absent key to 0 turned
    // every request that did not mention publishing into an unpublish.
    const publishing = resolvePublishing(req, post)
    if ('error' in publishing) return res.json({ error: publishing.error }, publishing.status)

    const updating = await guardWrite<any>(CMS_HOOKS.POST_UPDATING, {
      ...fields.values,
      ...(reassigned === post.user_id ? {} : { user_id: reassigned }),
      ...publishing.values
    }, { req, post }, { refused: 'Update rejected.' })

    if (!updating.ok) return res.json({ error: updating.error }, updating.status)
    const changes = updating.value

    if (changes?.published && !can(req.user, 'post.publish')) {
      return res.json({ error: 'You do not have permission to publish posts.' }, 403)
    }

    // What it said before, so this save can be undone.
    await PostRevision.snapshot(post, changes, req.userId ?? null)

    const updated = await Post.update(parseInt(req.params.id), changes)

    // A published post whose slug changed keeps its old URL working (a 301).
    await redirectIfSlugChanged('post', post, updated)

    // A real save supersedes whatever was autosaved while typing it.
    await PostRevision.clearAutosave(post.id, req.userId!)

    await saveTaxonomy(parseInt(req.params.id), req.body)
    await saveTerms(post.id, req.body, updated?.post_type !== post.post_type)

    await hooks.fire(CMS_HOOKS.POST_UPDATED, { post: updated, previous: post, userId: req.userId })

    res.json({ post: updated })
  },

  async destroy(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    // Seeing a post is not the same as being allowed to remove it.
    if (!can(req.user, 'post.delete', post)) {
      return res.json({ error: 'You do not have permission to delete this post.' }, 403)
    }

    // A token may trash, which a person can undo; emptying the trash cannot be
    // undone, so that stays with someone signed in.
    if (req.apiToken && post.deleted_at) {
      return res.json({ error: 'Deleting a post permanently requires a signed-in session.' }, 403)
    }

    const outcome = await removePost(req, post)
    if ('error' in outcome) return res.json({ error: outcome.error }, outcome.status)

    res.json({ message: outcome.message, trashed: outcome.trashed })
  },

  /** Take a post back out of the trash. */
  async restore(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    const outcome = await restorePost(req, post)
    if ('error' in outcome) return res.json({ error: outcome.error }, outcome.status)

    res.json({ post: await Post.find(post.id) })
  },

  /**
   * One action over many posts: trash, restore, delete, publish, draft.
   *
   * Each post is checked exactly as the single-post endpoint would check it,
   * so selecting forty rows cannot do to one of them what you could not do to
   * it alone. What failed is reported per post rather than failing the batch.
   */
  async bulk(req: Request, res: Response) {
    const { action, ids } = (req.body ?? {}) as { action?: string; ids?: unknown }
    const actions = ['trash', 'restore', 'delete', 'publish', 'draft']

    if (!action || !actions.includes(action) || !Array.isArray(ids) || ids.length === 0) {
      return res.json({ error: `Send an action (${actions.join(', ')}) and a list of ids.` }, 422)
    }

    const unique = [...new Set(ids.map(Number).filter(Number.isInteger))].slice(0, 200)
    const done: number[] = []
    const failed: Array<{ id: number; error: string }> = []

    for (const id of unique) {
      const post = await Post.find(id)
      if (!post || !mayEdit(req, post)) {
        failed.push({ id, error: 'Post not found' })
        continue
      }

      let outcome: { error: string; status: number } | Record<string, unknown>

      if (action === 'trash') {
        outcome = post.deleted_at ? { error: 'Already in the trash', status: 409 } : await removePost(req, post)
      } else if (action === 'delete') {
        outcome = post.deleted_at ? await removePost(req, post) : { error: 'Move it to the trash first', status: 409 }
      } else if (action === 'restore') {
        outcome = await restorePost(req, post)
      } else {
        outcome = await setStatus(req, post, action === 'publish' ? 'published' : 'draft')
      }

      if ('error' in outcome) failed.push({ id, error: String(outcome.error) })
      else done.push(id)
    }

    res.json({ done, failed })
  },

  /** Every saved version of a post, newest first. */
  async revisions(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    res.json({ revisions: await PostRevision.list(post.id) })
  },

  /** One revision, with its full text, to compare against the post. */
  async revision(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    const revision = await PostRevision.find(post.id, parseInt(req.params.revisionId))
    if (!revision) return res.json({ error: 'Revision not found' }, 404)

    res.json({ revision })
  },

  /**
   * Put an older version back.
   *
   * A save like any other — it goes through the same capability checks and
   * snapshots the current text first — so restoring is itself undoable.
   */
  async restoreRevision(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    if (post.published && !can(req.user, 'post.publish')) {
      return res.json({ error: 'You do not have permission to edit a published post.' }, 403)
    }

    const revision = await PostRevision.find(post.id, parseInt(req.params.revisionId))
    if (!revision) return res.json({ error: 'Revision not found' }, 404)

    const locked = await lockConflict(req, post)
    if (locked) return res.json(locked, 409)

    const changes ={ title: revision.title, content: revision.content, excerpt: revision.excerpt ?? '' }

    await PostRevision.snapshot(post, changes, req.userId ?? null)
    const updated = await Post.update(post.id, changes)

    await hooks.fire(CMS_HOOKS.POST_UPDATED, { post: updated, previous: post, userId: req.userId })

    res.json({ post: updated })
  },

  /**
   * Keep what is being typed, without saving it.
   *
   * The post is untouched — a live post does not change because its editor
   * paused. The copy waits in the revisions table, one per author, and the
   * editor offers it back if the page is reopened before a real save.
   */
  async autosave(req: Request, res: Response) {
    const post = await Post.find(parseInt(req.params.id))
    if (!post || !mayEdit(req, post)) {
      return res.json({ error: 'Post not found' }, 404)
    }

    const { title, content, excerpt } = (req.body ?? {}) as { title?: unknown; content?: unknown; excerpt?: unknown }
    if (typeof title !== 'string' || typeof content !== 'string') {
      return res.json({ error: 'title and content are required' }, 422)
    }

    // An autosave is harmless to the post, but one from a tab that lost the
    // lock is typing that will be offered back over the new holder's work.
    const locked = await lockConflict(req, post)
    if (locked) return res.json(locked, 409)

    const saved = await PostRevision.autosave(post.id, req.userId!, {
      title: title.slice(0, 200),
      content,
      excerpt: typeof excerpt === 'string' ? excerpt : null
    })

    res.json({ autosave: { id: saved?.id, created_at: saved?.created_at } })
  },

  /**
   * The first autosave of a post that has never been saved.
   *
   * Autosave needs a post to hang its copy on, so a new post had none: a tab
   * closed before the first Save lost everything typed into it. The editor
   * calls this once, on the first title or body worth keeping, and gets a
   * draft back; from then on it autosaves against that id like any other post.
   *
   * Always a draft, whatever is sent — this never publishes, schedules or makes
   * anything public — and only the text is taken. The rules a real save
   * enforces on a title and body (three and ten characters) wait for that
   * save: a draft is allowed to be the first few words of itself.
   */
  async autosaveNew(req: Request, res: Response) {
    const { title, content, excerpt, post_type, autosave_key } = (req.body ?? {}) as Record<string, unknown>
    if (typeof title !== 'string' || typeof content !== 'string') {
      return res.json({ error: 'title and content are required' }, 422)
    }
    // A stray keystroke is not a draft: see helpers/autosave.ts.
    if (!worthAutosaving(title, content)) {
      return res.json({ error: 'Nothing to save yet' }, 422)
    }

    // The editor's key for this screen. A repeat — its earlier response lost
    // after the row was written — gets the draft that request made, not a
    // second one.
    const key = validAutosaveKey(autosave_key) ? autosave_key : null
    if (autosave_key !== undefined && !key) return res.json({ errors: { autosave_key: ['Invalid key'] } }, 422)
    if (key) {
      const earlier = await Post.findByAutosaveKey(req.userId!, key)
      if (earlier) return res.json({ post: earlier })
    }

    const typed = await typeAndFields(post_type === undefined ? {} : { post_type }, null)
    if ('errors' in typed) return res.json({ errors: typed.errors }, 422)

    const creating = await guardWrite<any>(CMS_HOOKS.POST_CREATING, {
      user_id: req.userId!,
      title: title.slice(0, 200),
      content,
      ...(typeof excerpt === 'string' ? { excerpt } : {}),
      ...typed.values,
      status: 'draft',
      published: 0
    }, { req }, { refused: 'Post rejected.' })

    if (!creating.ok) return res.json({ error: creating.error }, creating.status)

    // A listener may adjust the text, not the state: what comes out of here is
    // a draft of the signed-in user's, whatever the filter returned.
    const value = creating.value as Record<string, unknown>
    let post: PostType
    try {
      post = await Post.create({
        title: String(value.title ?? ''),
        content: String(value.content ?? ''),
        ...(typeof value.excerpt === 'string' ? { excerpt: value.excerpt } : {}),
        ...(typeof value.post_type === 'string' ? { post_type: value.post_type } : {}),
        ...(key ? { autosave_key: key } : {}),
        user_id: req.userId!,
        status: 'draft',
        published: false
      })
    } catch (error) {
      // Two requests with one key raced, and the unique index let one in.
      const earlier = key ? await Post.findByAutosaveKey(req.userId!, key) : undefined
      if (earlier) return res.json({ post: earlier })
      throw error
    }

    // Its address is chosen on the first real save, from the title it has by
    // then, not from the first few letters typed.
    await Post.forgetSlug(post.id)
    post.slug = null as unknown as string

    await hooks.fire(CMS_HOOKS.POST_CREATED, { post, userId: req.userId })

    res.json({ post }, 201)
  },

  async feed(req: Request, res: Response) {
    // The built-in blog's feed. Restricted bodies are withheld unless the
    // access policy lets this reader have them — see services/gating.ts.
    const viewer = await viewerOf(req)
    const posts = (await Post.findPublished()).map((post) => withholdBody(post as unknown as Record<string, unknown>, viewer))
    res.json({ posts })
  },

  async feedShow(req: Request, res: Response) {
    const post = await Post.findPublishedById(parseInt(req.params.id))
    if (!post) {
      return res.json({ error: 'Post not found' }, 404)
    }
    res.json({ post: withholdBody(post as unknown as Record<string, unknown>, await viewerOf(req)) })
  }
}

/**
 * May this request act on this post?
 *
 * Its author always may, which is what every check here used to test on its
 * own. `post.edit` is the capability for everyone else's work, so an editor and
 * an admin stop getting "Post not found" for a post that plainly exists.
 */
function mayEdit(req: Request, post: PostType): boolean {
  // Through `can()` rather than comparing ids, so the role still counts: an
  // account that lost `post.edit.own` (or never confirmed its address) cannot
  // keep editing posts just because they carry its id.
  return can(req.user, 'post.edit', post)
}

/**
 * Who the post belongs to.
 *
 * A `user_id` in the body is honoured only for a caller who can edit anyone's
 * posts; for everyone else it is ignored rather than refused, because a body
 * that carries the author it already had should not fail a save.
 */
function authorFor(req: Request, fallback?: number): number {
  const requested = Number((req.body as { user_id?: unknown }).user_id)
  const current = fallback ?? req.userId!

  if (!Number.isInteger(requested) || requested === current) return current

  return can(req.user, 'post.edit') ? requested : current
}
