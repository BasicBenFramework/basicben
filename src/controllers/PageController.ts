import { validate, rules } from '@basicbenframework/core/validation'
import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { Page } from '../models/Page.ts'
import { seoFields, privateFlag } from '../services/seo-fields.ts'
import { redirectIfSlugChanged, releasePath } from '../services/redirects.ts'
import { pagePath } from '../models/content-paths.ts'
import type { Request, Response } from '../types/index.ts'
import { paginationFrom, meta } from '../models/pagination.ts'
import { guardWrite } from '../services/write-hooks.ts'

export const PageController = {
  async index(req: Request, res: Response) {
    const { page, perPage, offset } = paginationFrom(req.query as Record<string, string>)
    const { pages, total } = await Page.paginate({ perPage, offset })

    res.json({ pages, meta: meta(page, perPage, total) })
  },

  async tree(req: Request, res: Response) {
    const pages = await Page.tree()
    res.json({ pages })
  },

  async published(req: Request, res: Response) {
    const pages = await Page.findPublished()
    res.json({ pages })
  },

  async show(req: Request, res: Response) {
    const page = await Page.find(parseInt(req.params.id))
    if (!page) {
      return res.json({ error: 'Page not found' }, 404)
    }
    res.json({ page })
  },

  async showBySlug(req: Request, res: Response) {
    const page = await Page.findBySlug(req.params.slug)
    if (!page) {
      return res.json({ error: 'Page not found' }, 404)
    }
    res.json({ page })
  },

  async showPublishedBySlug(req: Request, res: Response) {
    const page = await Page.findPublishedBySlug(req.params.slug)
    if (!page) {
      return res.json({ error: 'Page not found' }, 404)
    }
    res.json({ page })
  },

  async store(req: Request, res: Response) {
    const result = await validate(req.body, {
      title: [rules.required, rules.string, rules.min(2), rules.max(200)]
    })

    if (result.fails()) {
      return res.json({ errors: result.errors }, 422)
    }

    const {
      title,
      slug,
      content,
      featured_image,
      template,
      published,
      parent_id,
      menu_order,
      meta_title,
      meta_description
    } = req.body as {
      title: string
      slug?: string
      content?: string
      featured_image?: number | null
      template?: string
      published?: boolean
      parent_id?: number
      menu_order?: number
      meta_title?: string
      meta_description?: string
    }

    // Check for slug uniqueness if provided
    if (slug) {
      const exists = await Page.slugExists(slug)
      if (exists) {
        return res.json({ errors: { slug: ['Slug already exists'] } }, 422)
      }
    }

    const seo = seoFields(req.body)
    if ('errors' in seo) return res.json({ errors: seo.errors }, 422)

    const creating = await guardWrite(CMS_HOOKS.PAGE_CREATING, {
      ...seo.values,
      title,
      slug,
      content,
      // A page can carry a hero image now, the way a post always could. It
      // arrives as a media id; an unset picker sends nothing rather than ''.
      featured_image: mediaId(featured_image),
      template,
      published,
      // Published for the people who can edit pages, hidden from every public
      // surface. See migration 043 and `livePage`.
      ...('is_private' in req.body ? { is_private: privateFlag(req.body.is_private) } : {}),
      parent_id,
      menu_order,
      meta_title,
      meta_description
    }, { req }, { refused: 'Page rejected.' })

    if (!creating.ok) return res.json({ error: creating.error }, creating.status)
    const draft = creating.value

    const page = await Page.create(draft)

    // A redirect from this path would shadow the new page.
    if (page?.published) await releasePath(pagePath(page.slug))

    await hooks.fire(CMS_HOOKS.PAGE_CREATED, { page, userId: req.userId })

    res.json({ page }, 201)
  },

  async update(req: Request, res: Response) {
    const page = await Page.find(parseInt(req.params.id))
    if (!page) {
      return res.json({ error: 'Page not found' }, 404)
    }

    const result = await validate(req.body, {
      title: [rules.required, rules.string, rules.min(2), rules.max(200)]
    })

    if (result.fails()) {
      return res.json({ errors: result.errors }, 422)
    }

    const {
      title,
      slug,
      content,
      featured_image,
      template,
      published,
      parent_id,
      menu_order,
      meta_title,
      meta_description
    } = req.body as {
      title: string
      slug?: string
      content?: string
      featured_image?: number | null
      template?: string
      published?: boolean
      parent_id?: number
      menu_order?: number
      meta_title?: string
      meta_description?: string
    }

    // Check for slug uniqueness if changed
    if (slug && slug !== page.slug) {
      const exists = await Page.slugExists(slug, page.id)
      if (exists) {
        return res.json({ errors: { slug: ['Slug already exists'] } }, 422)
      }
    }

    // Prevent setting parent to self
    if (parent_id === page.id) {
      return res.json({ errors: { parent_id: ['Cannot set page as its own parent'] } }, 422)
    }

    const seo = seoFields(req.body)
    if ('errors' in seo) return res.json({ errors: seo.errors }, 422)

    const updating = await guardWrite(CMS_HOOKS.PAGE_UPDATING, {
      ...seo.values,
      title,
      slug,
      content,
      // Only when the request mentioned it. Sending null unconditionally would
      // mean any client that does not know about featured images strips the one
      // a page already has.
      ...('featured_image' in req.body ? { featured_image: mediaId(featured_image) } : {}),
      template,
      published,
      ...('is_private' in req.body ? { is_private: privateFlag(req.body.is_private) } : {}),
      parent_id,
      menu_order,
      meta_title,
      meta_description
    }, { req, page }, { refused: 'Update rejected.' })

    if (!updating.ok) return res.json({ error: updating.error }, updating.status)
    const changes = updating.value

    const updated = await Page.update(parseInt(req.params.id), changes)

    // A published page whose slug changed keeps its old URL working (a 301).
    await redirectIfSlugChanged('page', page, updated)

    await hooks.fire(CMS_HOOKS.PAGE_UPDATED, { page: updated, previous: page, userId: req.userId })

    res.json({ page: updated })
  },

  async destroy(req: Request, res: Response) {
    const page = await Page.find(parseInt(req.params.id))
    if (!page) {
      return res.json({ error: 'Page not found' }, 404)
    }

    // A deleted page is exactly what a rebuild needs to know about, and until
    // page.deleted existed it was the one content change that notified nothing.
    const intent = await guardWrite(CMS_HOOKS.PAGE_DELETING, { page, cancel: false }, { req }, { refused: 'Deletion rejected.' })
    if (!intent.ok) return res.json({ error: intent.error }, intent.status)

    await Page.delete(parseInt(req.params.id))

    await hooks.fire(CMS_HOOKS.CONTENT_DELETE, { type: 'page', page, userId: req.userId })
    await hooks.fire(CMS_HOOKS.PAGE_DELETED, { page, userId: req.userId })

    res.json({ message: 'Page deleted' })
  },

  async reorder(req: Request, res: Response) {
    const { pages } = req.body as { pages: { id: number; menu_order: number }[] }

    if (!pages || !Array.isArray(pages)) {
      return res.json({ errors: { pages: ['Pages array is required'] } }, 422)
    }

    await Page.reorder(pages)
    res.json({ message: 'Pages reordered' })
  }
}

/**
 * A media id, or nothing.
 *
 * The picker clears itself by sending null, and an empty <select> sends the
 * empty string — which would be written as a foreign key of '' and fail on
 * Postgres rather than mean "no image".
 */
function mediaId(value: number | null | undefined): number | null {
  const id = Number(value)

  return Number.isInteger(id) && id > 0 ? id : null
}
