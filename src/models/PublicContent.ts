/**
 * Queries for the public content API.
 *
 * Separate from the admin models on purpose. Every column reaching an anonymous
 * or token-bearing reader is named here, so adding a column to `posts` cannot
 * quietly publish it — which is exactly what `SELECT posts.*` plus a list of
 * fields to strip would do. The admin models keep using `*`; they answer to a
 * signed-in user whose role was already checked.
 *
 * The queries and the shapes they return live here; turning rows into those
 * shapes is public-shapes.ts, and the share cards and JSON-LD public-seo.ts.
 *
 * Comments are absent from this surface deliberately: the table stores
 * `author_email` for unauthenticated commenters, and a public feed of reader
 * email addresses is a data-protection incident rather than a feature.
 */

import { getDb } from '@basicbenframework/core/db'
import { getStorage } from '../site/storage.ts'
import { livePost, livePage } from './visibility.ts'
import type { ResponsiveImage } from './images.ts'
import type { Viewer } from '../services/access.ts'
import { taxonomyWhere } from './Taxonomy.ts'
import { mediaUrl } from './public-seo.ts'
import { shapePosts, shapePages, shapeAuthors, type PostRow, type PageRow, type AuthorRow } from './public-shapes.ts'

export type ContentFormat = 'html' | 'markdown'

/**
 * A post as the content API returns it.
 *
 * The field comments here are the API reference: `scripts/generate-api-reference.js`
 * reads this file and emits the table the docs render, so the description a
 * consumer sees is the one sitting next to the field. Writing that table by
 * hand would make it a second place for the shape to drift, and prose drifts
 * silently.
 */
export interface PublicPost {
  /** Stable identifier. Accepted anywhere a slug is. */
  id: number
  /** URL segment. Null on posts written before slugs existed. */
  slug: string | null
  /** Plain text, never markup. */
  title: string
  /** Short summary, if the author wrote one. */
  excerpt: string | null
  /** The body, in whichever `format` this item reports. Null when `gated`: the site's access policy did not let this request read it (with the members feature, send a member session as `X-Member-Token`). */
  content: string | null
  /** What `content` actually is — not what you asked for. See `?format=`. */
  format: ContentFormat
  /** Who may read the body: `public`, or a level the site's access policy defines (the members feature: `members`, `paid`). */
  visibility: string
  /** True when this response withholds the body because the request may not read it. */
  gated: boolean
  /** Absolute URL of the featured image, or null. */
  featured_image_url: string | null
  /** The author's display name. Never their address. */
  author: string | null
  /** The author's profile — biography, link and avatar. Null if the account is gone. */
  author_profile: { id: number; name: string; slug: string | null; bio: string | null; website: string | null; avatar_url: string | null } | null
  /** Every category on the post. Empty when uncategorised. */
  categories: Array<{ id: number; name: string; slug: string }>
  /** Every tag on the post. Empty when untagged. */
  tags: Array<{ id: number; name: string; slug: string }>
  /** Content type key: `post` for a blog post, or a custom type such as `recipe`. See `?type=` and `/api/v1/types`. */
  type: string
  /** Custom field values keyed by field key, typed as the content type declares them. Empty when it has none; null when `gated`, like `content`. */
  fields: Record<string, unknown> | null
  /** Custom taxonomy terms keyed by taxonomy key. Categories and tags stay in their own fields. */
  terms: Record<string, Array<{ id: number; name: string; slug: string }>>
  /** SEO title override, if set. */
  meta_title: string | null
  /** SEO description override, if set. */
  meta_description: string | null
  /** The featured image with its dimensions, alt text and a srcset when IMAGE_TRANSFORM_URL is set. */
  featured_image: ResponsiveImage | null
  /** Open Graph card: title, description and image, each falling back to the SEO fields, the excerpt and the featured image. */
  og: SocialCard
  /** Twitter card, falling back to the Open Graph card. */
  twitter: SocialCard
  /** Where this was first published, if somewhere else. Emit as rel=canonical. */
  canonical_url: string | null
  /** True when the author asked search engines not to index this. Emit a robots noindex meta tag. */
  noindex: boolean
  /** schema.org BlogPosting, ready to embed as application/ld+json. */
  structured_data: Record<string, unknown>
  /** When it went live, ISO 8601. Posts are ordered by this, newest first. */
  published_at: string
  /** When it last changed, ISO 8601. */
  updated_at: string
}

/** A social share card, with every fallback already applied. */
export interface SocialCard {
  title: string
  description: string | null
  image_url: string | null
}

/** Named once so the list and single-item queries cannot drift apart. */
const POST_COLUMNS = `
  posts.id,
  posts.post_type,
  posts.fields,
  posts.slug,
  posts.title,
  posts.excerpt,
  posts.content,
  posts.content_html,
  posts.meta_title,
  posts.meta_description,
  posts.visibility,
  posts.created_at,
  posts.updated_at,
  posts.publish_at,
  posts.og_title,
  posts.og_description,
  posts.twitter_title,
  posts.twitter_description,
  posts.canonical_url,
  posts.noindex,
  media.width AS featured_image_width,
  media.height AS featured_image_height,
  media.alt_text AS featured_image_alt,
  og_media.path AS og_image_path,
  twitter_media.path AS twitter_image_path,
  users.id AS author_id,
  users.name AS author_name,
  users.slug AS author_slug,
  users.bio AS author_bio,
  users.website AS author_website,
  avatars.path AS author_avatar_path,
  media.path AS featured_image_path
`

const POST_JOINS = `
  FROM posts
  JOIN users ON posts.user_id = users.id
  LEFT JOIN media ON media.id = posts.featured_image
  LEFT JOIN media AS avatars ON avatars.id = users.avatar_id
  LEFT JOIN media AS og_media ON og_media.id = posts.og_image
  LEFT JOIN media AS twitter_media ON twitter_media.id = posts.twitter_image
`

/** The same for pages, which carry a featured image of their own now. */
const PAGE_COLUMNS = `
  pages.id,
  pages.slug,
  pages.title,
  pages.content,
  pages.content_html,
  pages.meta_title,
  pages.meta_description,
  pages.created_at,
  pages.updated_at,
  NULL AS publish_at,
  pages.og_title,
  pages.og_description,
  pages.twitter_title,
  pages.twitter_description,
  pages.canonical_url,
  pages.noindex,
  media.width AS featured_image_width,
  media.height AS featured_image_height,
  media.alt_text AS featured_image_alt,
  og_media.path AS og_image_path,
  twitter_media.path AS twitter_image_path,
  media.path AS featured_image_path
`

const PAGE_JOINS = `
  FROM pages
  LEFT JOIN media ON media.id = pages.featured_image
  LEFT JOIN media AS og_media ON og_media.id = pages.og_image
  LEFT JOIN media AS twitter_media ON twitter_media.id = pages.twitter_image
`

/** The filters a post listing and a feed share. Each takes a slug or an id. */
export interface PostFilters {
  category?: string
  tag?: string
  author?: string
  /** Title or excerpt contains. The content API only; feeds take no search. */
  search?: string
}

/**
 * The WHERE fragments for `?category=`, `?tag=`, `?author=` and `?search=`,
 * against the posts table aliased `alias`.
 *
 * One builder for the content API and the feeds, so `/feed.xml?category=x`
 * and `/api/v1/posts?category=x` can never select different posts.
 *
 * - **category** matches *any* of the post's categories, from
 *   `post_categories` — the join table is authoritative (migration 019);
 *   `posts.category_id` is only the primary one, kept in step with it. A post
 *   filed under both "AI" and "Jobs" belongs in either listing.
 * - Every filter accepts a slug or an id, because a consumer holding either
 *   should not have to look the other up first.
 */
export function postFilterWhere(alias: string, filters: PostFilters): { where: string[]; params: unknown[] } {
  const where: string[] = []
  const params: unknown[] = []
  const { category, tag, author, search } = filters

  if (category) {
    where.push(`${alias}.id IN (
        SELECT pc.post_id FROM post_categories pc
        JOIN categories ON categories.id = pc.category_id
        WHERE categories.slug = ? OR categories.id = ?
      )`)
    params.push(category, Number(category) || -1)
  }

  if (tag) {
    where.push(`${alias}.id IN (
        SELECT pt.post_id FROM post_tags pt
        JOIN tags ON tags.id = pt.tag_id
        WHERE tags.slug = ? OR tags.id = ?
      )`)
    params.push(tag, Number(tag) || -1)
  }

  if (author) {
    // An author archive: every post by one person.
    where.push(`${alias}.user_id IN (SELECT users.id FROM users WHERE users.slug = ? OR users.id = ?)`)
    params.push(author, Number(author) || -1)
  }

  if (search) {
    where.push(`(${alias}.title LIKE ? OR ${alias}.excerpt LIKE ?)`)
    params.push(`%${search}%`, `%${search}%`)
  }

  return { where, params }
}

/** `?format=markdown` returns the source; anything else returns rendered HTML. */
export function contentFormat(query: Record<string, string>): ContentFormat {
  return query.format === 'markdown' ? 'markdown' : 'html'
}

export const PublicContent = {
  /**
   * Published posts, newest first.
   *
   * Filtering happens in SQL rather than over the page that happened to load —
   * filtering a page client-side gives an answer that depends on the page size,
   * which is a bug that only shows up once there is enough content.
   */
  async posts(
    options: {
      page?: number
      perPage?: number
      offset?: number
      category?: string
      tag?: string
      author?: string
      search?: string
      format?: ContentFormat
      /** The reader, from `viewerOf(req)`; the access policy decides what it unlocks. */
      viewer?: Viewer | null
      /** A content type key, or `any` for every public type. Defaults to `post`. */
      type?: string
      /** Custom taxonomy filters, taxonomy key to term slug or id. */
      taxonomy?: Record<string, string>
    } = {}
  ): Promise<{ posts: PublicPost[]; total: number }> {
    const db = await getDb()
    const { perPage = 10, offset = 0, category, tag, author, search, format = 'html', type = 'post', taxonomy = {}, viewer = null } = options

    const where: string[] = [livePost('posts')]
    const params: unknown[] = []

    // One content type, `post` unless asked, so a consumer written before
    // content types existed sees exactly the posts it always did.
    const typed = typeWhere('posts', type)
    where.push(typed.where)
    params.push(...typed.params)

    const terms = taxonomyWhere('posts', taxonomy)
    where.push(...terms.where)
    params.push(...terms.params)

    // Shared with the feeds, so the two never select different posts.
    const filtered = postFilterWhere('posts', { category, tag, author, search })
    where.push(...filtered.where)
    params.push(...filtered.params)

    const clause = `WHERE ${where.join(' AND ')}`

    const counted = (await db.get(
      `SELECT COUNT(*) AS total ${POST_JOINS} ${clause}`,
      params
    )) as { total: number } | undefined

    const rows = (await db.all(
      `SELECT ${POST_COLUMNS} ${POST_JOINS} ${clause}
       ORDER BY COALESCE(posts.publish_at, posts.created_at) DESC, posts.id DESC
       LIMIT ? OFFSET ?`,
      [...params, perPage, offset]
    )) as PostRow[]

    return {
      posts: await shapePosts(rows, format, viewer),
      total: Number(counted?.total) || 0
    }
  },

  /**
   * One published post, by slug or id.
   *
   * Slugs are nullable on posts — the column was added after the table — so a
   * post that never got one is still reachable by id rather than invisible.
   */
  async post(
    identifier: string,
    format: ContentFormat = 'html',
    /** `viewer`: the reader, from `viewerOf(req)`. `type`: the content type key. */
    { viewer = null, type = 'post' }: { viewer?: Viewer | null; type?: string } = {}
  ): Promise<PublicPost | null> {
    const db = await getDb()
    // The same type rule as the listing: a recipe is not at /api/v1/posts/:slug
    // unless the caller asks for recipes (or `any`), so a front end routing
    // `/blog/:slug` through this cannot render a recipe at a blog URL.
    const typed = typeWhere('posts', type)

    const row = (await db.get(
      `SELECT ${POST_COLUMNS} ${POST_JOINS}
       WHERE ${livePost('posts')} AND ${typed.where} AND (posts.slug = ? OR posts.id = ?)`,
      [...typed.params, identifier, Number(identifier) || -1]
    )) as PostRow | undefined

    if (!row) return null

    return (await shapePosts([row], format, viewer))[0]
  },

  /** Published pages, newest first. */
  async pages(
    options: { perPage?: number; offset?: number; format?: ContentFormat } = {}
  ): Promise<{ pages: PublicPage[]; total: number }> {
    const db = await getDb()
    const { perPage = 10, offset = 0, format = 'html' } = options

    const counted = (await db.get(
      `SELECT COUNT(*) AS total FROM pages WHERE ${livePage('pages')}`
    )) as { total: number } | undefined

    const rows = (await db.all(
      `SELECT ${PAGE_COLUMNS} ${PAGE_JOINS}
       WHERE ${livePage('pages')}
       ORDER BY pages.created_at DESC
       LIMIT ? OFFSET ?`,
      [perPage, offset]
    )) as PageRow[]

    return { pages: await shapePages(rows, format), total: Number(counted?.total) || 0 }
  },

  /** One published page, by slug or id. */
  async page(identifier: string, format: ContentFormat = 'html'): Promise<PublicPage | null> {
    const db = await getDb()

    const row = (await db.get(
      `SELECT ${PAGE_COLUMNS} ${PAGE_JOINS}
       WHERE ${livePage('pages')} AND (pages.slug = ? OR pages.id = ?)`,
      [identifier, Number(identifier) || -1]
    )) as PageRow | undefined

    return row ? (await shapePages([row], format))[0] : null
  },

  /**
   * Every category, with how many published posts sit in it.
   *
   * Categories with no published posts are still listed, with a count of zero.
   * A consumer building navigation wants the empty ones visible rather than
   * having to discover them by fetching posts.
   */
  async categories(): Promise<PublicCategory[]> {
    const db = await getDb()

    const rows = (await db.all(`
      SELECT c.id, c.name, c.slug, c.description,
             COUNT(p.id) AS post_count
      FROM categories c
      LEFT JOIN post_categories pc ON pc.category_id = c.id
      LEFT JOIN posts p ON p.id = pc.post_id AND ${livePost('p')}
      GROUP BY c.id, c.name, c.slug, c.description
      ORDER BY c.name ASC
    `)) as Array<Omit<PublicCategory, 'post_count'> & { post_count: number | string }>

    return rows.map((row) => ({ ...row, post_count: Number(row.post_count) || 0 }))
  },

  /** Tags with their published-post counts. */
  async tags(): Promise<PublicTag[]> {
    const db = await getDb()

    const rows = (await db.all(`
      SELECT t.id, t.name, t.slug,
             COUNT(p.id) AS post_count
      FROM tags t
      LEFT JOIN post_tags pt ON pt.tag_id = t.id
      LEFT JOIN posts p ON p.id = pt.post_id AND ${livePost('p')}
      GROUP BY t.id, t.name, t.slug
      ORDER BY t.name ASC
    `)) as Array<Omit<PublicTag, 'post_count'> & { post_count: number | string }>

    return rows.map((row) => ({ ...row, post_count: Number(row.post_count) || 0 }))
  },

  /**
   * Every author with something published, newest names first by post count.
   *
   * Only people who have published: an account with no posts is a user, not an
   * author, and listing one exposes that the account exists to anyone who asks
   * for the author index. Counts come from the same `livePost` filter the
   * post listing uses, so an archive link never leads to an empty page.
   */
  async authors(): Promise<PublicAuthor[]> {
    const db = await getDb()

    const rows = (await db.all(`
      SELECT users.id, users.name, users.slug, users.bio, users.website,
             avatars.path AS avatar_path,
             COUNT(posts.id) AS post_count
      FROM users
      JOIN posts ON posts.user_id = users.id AND ${livePost('posts')}
      LEFT JOIN media AS avatars ON avatars.id = users.avatar_id
      GROUP BY users.id, users.name, users.slug, users.bio, users.website, avatars.path
      ORDER BY users.name ASC
    `)) as AuthorRow[]

    return shapeAuthors(rows)
  },

  /** One author, by slug or id. Null when they have published nothing. */
  async author(identifier: string): Promise<PublicAuthor | null> {
    const db = await getDb()

    const row = (await db.get(
      `SELECT users.id, users.name, users.slug, users.bio, users.website,
              avatars.path AS avatar_path,
              COUNT(posts.id) AS post_count
       FROM users
       JOIN posts ON posts.user_id = users.id AND ${livePost('posts')}
       LEFT JOIN media AS avatars ON avatars.id = users.avatar_id
       WHERE users.slug = ? OR users.id = ?
       GROUP BY users.id, users.name, users.slug, users.bio, users.website, avatars.path`,
      [identifier, Number(identifier) || -1]
    )) as AuthorRow | undefined

    if (!row) return null

    return (await shapeAuthors([row]))[0]
  },

  /** One media item. */
  async media(id: number): Promise<PublicMedia | null> {
    const db = await getDb()

    const row = (await db.get(
      `SELECT id, path, mime_type, size, alt_text, created_at
       FROM media WHERE id = ?`,
      [id]
    )) as
      | { id: number; path: string; mime_type: string; size: number; alt_text: string | null; created_at: string }
      | undefined

    if (!row) return null

    const storage = await getStorage()

    return {
      id: row.id,
      url: mediaUrl(storage, row.path),
      mime_type: row.mime_type,
      size: row.size,
      alt_text: row.alt_text,
      created_at: row.created_at
    }
  }
}

/** A page as the content API returns it. A post without the blog machinery. */
export interface PublicPage {
  /** Stable identifier. Accepted anywhere a slug is. */
  id: number
  /** URL segment. Required on pages, unlike posts. */
  slug: string
  /** Plain text, never markup. */
  title: string
  /** The body, in whichever `format` this item reports. */
  content: string
  /** What `content` actually is — not what you asked for. See `?format=`. */
  format: ContentFormat
  /** Absolute URL of the featured image, or null. */
  featured_image_url: string | null
  /** SEO title override, if set. */
  meta_title: string | null
  /** SEO description override, if set. */
  meta_description: string | null
  /** The featured image with its dimensions, alt text and a srcset when IMAGE_TRANSFORM_URL is set. */
  featured_image: ResponsiveImage | null
  /** Open Graph card: title, description and image, each falling back to the SEO fields and the featured image. */
  og: SocialCard
  /** Twitter card, falling back to the Open Graph card. */
  twitter: SocialCard
  /** Where this was first published, if somewhere else. Emit as rel=canonical. */
  canonical_url: string | null
  /** True when the author asked search engines not to index this. Emit a robots noindex meta tag. */
  noindex: boolean
  /** When it was created, ISO 8601. */
  published_at: string
  /** When it last changed, ISO 8601. */
  updated_at: string
}

/** A category, with how many published posts sit in it. */
export interface PublicCategory {
  /** Stable identifier. */
  id: number
  /** Display name. */
  name: string
  /** URL segment. Accepted by `?category=`. */
  slug: string
  /** Longer description, if one was written. */
  description: string | null
  /** Published posts in this category. Zero is returned, not omitted. */
  post_count: number
}

/** A tag, with how many published posts carry it. */
export interface PublicTag {
  /** Stable identifier. */
  id: number
  /** Display name. */
  name: string
  /** URL segment. Accepted by `?tag=`. */
  slug: string
  /** Published posts carrying this tag. */
  post_count: number
}

/**
 * An author, as a byline and an archive page need them.
 *
 * The address, the role and everything else on the account stay behind the
 * admin API. What is here is what a reader is meant to see.
 */
export interface PublicAuthor {
  /** Stable identifier. Accepted anywhere a slug is. */
  id: number
  /** Display name, as it appears on a byline. */
  name: string
  /** URL segment for the author's archive. Accepted by `?author=`. */
  slug: string | null
  /** The biography they wrote, if any. */
  bio: string | null
  /** Their own site, if they gave one. */
  website: string | null
  /** Absolute URL of their avatar, or null. */
  avatar_url: string | null
  /** How many published posts they have. Never zero — unpublished authors are not listed. */
  post_count: number
}

/**
 * A media item.
 *
 * `uploaded_by` and the original filename stay internal — a consumer needs the
 * URL, the type and the alt text, not who uploaded it.
 */
export interface PublicMedia {
  /** Stable identifier. */
  id: number
  /** Absolute URL of the file. */
  url: string
  /** MIME type as recorded at upload. */
  mime_type: string
  /** Size in bytes. */
  size: number
  /** Alt text, if an editor supplied one. */
  alt_text: string | null
  /** When it was uploaded, ISO 8601. */
  created_at: string
}

// --- Content types and custom taxonomies (migrations 038–040) ---------------

/**
 * The SQL fragment that narrows posts to one content type, or every public
 * one for `any`. Bound, because the key is input. A type that does not exist
 * or is not public matches nothing: an unknown `?type=` is an empty listing,
 * never an unfiltered one.
 */
function typeWhere(alias: string, type: string): { where: string; params: unknown[] } {
  const publicTypes = 'SELECT key FROM content_types WHERE is_public = 1'

  if (type === 'any') return { where: `${alias}.post_type IN (${publicTypes})`, params: [] }

  return { where: `(${alias}.post_type = ? AND ${alias}.post_type IN (${publicTypes}))`, params: [type] }
}
