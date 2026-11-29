import { PublicContent, contentFormat } from '../models/PublicContent.ts'
import { paginationFrom, meta, PUBLIC_PER_PAGE } from '../models/pagination.ts'
import { taxonomyFilters } from '../models/Taxonomy.ts'
import { viewerOf } from '../services/access.ts'
import type { Request, Response } from '../types/index.ts'

/**
 * The read-only content API, mounted at /api/v1.
 *
 * Versioned where the admin API is not, because this one has consumers the site
 * does not control — a static build, someone's app — and breaking them silently
 * on a Tuesday is exactly what a version prefix exists to prevent.
 *
 * Everything here is a read. There is no v1 write surface: the admin API
 * already has one, gated on roles, and a second path to the same mutations is a
 * second place for an authorization bug to live.
 */
export const PublicApiController = {
  async posts(req: Request, res: Response) {
    const { page, perPage, offset } = paginationFrom(req.query, PUBLIC_PER_PAGE)

    const { posts, total } = await PublicContent.posts({
      perPage,
      offset,
      category: req.query.category,
      tag: req.query.tag,
      author: req.query.author,
      search: req.query.search,
      format: contentFormat(req.query),
      // Identified by `identifyViewer` in v1.ts; restricted bodies are withheld without a reader the policy lets in.
      viewer: await viewerOf(req),
      // Content types and custom taxonomies. `type` defaults to `post` in the
      // model, so leaving it off is the listing every consumer already had.
      type: req.query.type || undefined,
      // `?tax=cuisine:italian` and `?taxonomy[cuisine]=italian` alike.
      taxonomy: taxonomyFilters(req.query, req.query.tax)
    })

    res.json({ data: posts, meta: meta(page, perPage, total) })
  },

  async post(req: Request, res: Response) {
    const post = await PublicContent.post(req.params.slug, contentFormat(req.query), { viewer: await viewerOf(req), type: req.query.type || 'post' })

    if (!post) {
      return res.json({ error: 'Not found' }, 404)
    }

    res.json({ data: post })
  },

  async pages(req: Request, res: Response) {
    const { page, perPage, offset } = paginationFrom(req.query, PUBLIC_PER_PAGE)

    const { pages, total } = await PublicContent.pages({
      perPage,
      offset,
      format: contentFormat(req.query)
    })

    res.json({ data: pages, meta: meta(page, perPage, total) })
  },

  async page(req: Request, res: Response) {
    const found = await PublicContent.page(req.params.slug, contentFormat(req.query))

    if (!found) {
      return res.json({ error: 'Not found' }, 404)
    }

    res.json({ data: found })
  },

  async authors(_req: Request, res: Response) {
    res.json({ data: await PublicContent.authors() })
  },

  async author(req: Request, res: Response) {
    const found = await PublicContent.author(req.params.slug)

    if (!found) {
      return res.json({ error: 'Not found' }, 404)
    }

    res.json({ data: found })
  },

  async categories(_req: Request, res: Response) {
    res.json({ data: await PublicContent.categories() })
  },

  async tags(_req: Request, res: Response) {
    res.json({ data: await PublicContent.tags() })
  },

  async media(req: Request, res: Response) {
    const id = Number(req.params.id)

    if (!Number.isInteger(id)) {
      return res.json({ error: 'Not found' }, 404)
    }

    const item = await PublicContent.media(id)

    if (!item) {
      return res.json({ error: 'Not found' }, 404)
    }

    res.json({ data: item })
  }
}
