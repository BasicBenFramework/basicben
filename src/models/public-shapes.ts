/**
 * Rows from the public content queries, turned into what the content API
 * returns: tags, categories and custom terms attached in one query per page,
 * restricted bodies withheld, media resolved, the share cards and JSON-LD
 * filled in (public-seo.ts).
 */

import { getDb } from '@basicbenframework/core/db'
import { excerpt as plainText } from '@basicbenframework/core/content'
import { getStorage } from '../site/storage.ts'
import { publicExcerpt } from '../services/gating.ts'
import { mayRead, visibilityOf, type Viewer } from '../services/access.ts'
import { ContentType, publicFieldValues, type ContentTypeRecord } from './ContentType.ts'
import { mediaUrl, iso, routeBaseOf, seoFor, blogPosting, type Storage } from './public-seo.ts'
import type { ContentFormat, PublicPost, PublicPage, PublicAuthor } from './PublicContent.ts'

/** The social and indexing columns posts and pages share. */
export interface SeoRow {
  og_title: string | null
  og_description: string | null
  og_image_path: string | null
  twitter_title: string | null
  twitter_description: string | null
  twitter_image_path: string | null
  canonical_url: string | null
  noindex: number | boolean | null
  featured_image_width: number | null
  featured_image_height: number | null
  featured_image_alt: string | null
  publish_at: string | null
}

export interface PostRow extends SeoRow {
  id: number
  post_type: string | null
  fields: string | null
  slug: string | null
  title: string
  excerpt: string | null
  content: string
  content_html: string | null
  featured_image_path: string | null
  author_id: number | null
  author_name: string | null
  author_slug: string | null
  author_bio: string | null
  author_website: string | null
  author_avatar_path: string | null
  meta_title: string | null
  meta_description: string | null
  visibility: string | null
  created_at: string
  updated_at: string
}

export interface PageRow extends SeoRow {
  id: number
  slug: string
  title: string
  content: string
  content_html: string | null
  featured_image_path: string | null
  meta_title: string | null
  meta_description: string | null
  created_at: string
  updated_at: string
}

/** An author row as the archive queries return it: the profile, plus a count. */
export interface AuthorRow {
  id: number
  name: string
  slug: string | null
  bio: string | null
  website: string | null
  avatar_path: string | null
  post_count: number | string
}

/**
 * Attach tags and resolve image URLs for a batch of posts.
 *
 * Tags come back in one query for the whole page rather than one per post — the
 * N+1 here would be invisible on a seeded database and painful on a real one.
 */
export async function shapePosts(rows: PostRow[], format: ContentFormat, viewer: Viewer | null = null): Promise<PublicPost[]> {
  if (rows.length === 0) return []

  const db = await getDb()
  const ids = rows.map((row) => row.id)
  const placeholders = ids.map(() => '?').join(', ')

  const group = (
    rowsFor: Array<{ post_id: number; id: number; name: string; slug: string }>
  ) => {
    const byPost = new Map<number, Array<{ id: number; name: string; slug: string }>>()

    for (const row of rowsFor) {
      const list = byPost.get(row.post_id) ?? []
      list.push({ id: row.id, name: row.name, slug: row.slug })
      byPost.set(row.post_id, list)
    }

    return byPost
  }

  // Both in one query each for the whole page rather than one per post: the
  // N+1 here is invisible on a seeded database and painful on a real one.
  const tagsByPost = group(
    (await db.all(
      `SELECT pt.post_id, t.id, t.name, t.slug
       FROM post_tags pt
       JOIN tags t ON t.id = pt.tag_id
       WHERE pt.post_id IN (${placeholders})
       ORDER BY t.name ASC`,
      ids
    )) as Array<{ post_id: number; id: number; name: string; slug: string }>
  )

  const categoriesByPost = group(
    (await db.all(
      `SELECT pc.post_id, c.id, c.name, c.slug
       FROM post_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.post_id IN (${placeholders})
       ORDER BY c.name ASC`,
      ids
    )) as Array<{ post_id: number; id: number; name: string; slug: string }>
  )

  const types = await ContentType.all()
  const termsByPost = await customTerms(db, ids, placeholders)
  const storage = await getStorage()

  return rows.map((gatedRow) => {
    // Every field derived from the excerpt (OG, Twitter, structured data)
    // reads it from this row, so the gated excerpt is decided once, here.
    const row = mayRead(gatedRow, viewer)
      ? gatedRow
      : { ...gatedRow, excerpt: publicExcerpt(gatedRow.excerpt, plainText(gatedRow.content ?? '', Number.MAX_SAFE_INTEGER), gatedRow.visibility, viewer) }

    return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    ...contentFor(row.content, row.content_html, format),
    // A gated post is still listed; only its body is withheld, after the
    // format is decided so `format` still says what a member would get.
    ...(mayRead(row, viewer) ? {} : { content: null }),
    visibility: visibilityOf(row.visibility),
    gated: !mayRead(row, viewer),
    featured_image_url:
      row.featured_image_path && storage ? mediaUrl(storage, row.featured_image_path) : null,
    author: row.author_name,
    // `author` stays the display name it has always been — changing its type
    // would break every consumer reading a byline — and the profile arrives
    // beside it, so a static build can render a face and a biography without a
    // second request per post.
    author_profile: shapeAuthor(row, storage),
    categories: categoriesByPost.get(row.id) ?? [],
    tags: tagsByPost.get(row.id) ?? [],
    type: row.post_type || 'post',
    // Custom fields can carry the substance of an entry (a recipe's method),
    // so a gated entry withholds them with the body.
    fields: mayRead(row, viewer) ? fieldsFor(types, row) : null,
    terms: termsByPost.get(row.id) ?? {},
    meta_title: row.meta_title,
    meta_description: row.meta_description,
    ...seoFor(row, storage, row.excerpt),
    structured_data: blogPosting(row, storage, types),
    published_at: iso(row.publish_at ?? row.created_at),
    updated_at: row.updated_at
    }
  })
}

/** Pages, with their featured image resolved in one adapter lookup per batch. */
export async function shapePages(rows: PageRow[], format: ContentFormat): Promise<PublicPage[]> {
  const storage = await getStorage()

  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    ...contentFor(row.content, row.content_html, format),
    featured_image_url:
      row.featured_image_path && storage ? mediaUrl(storage, row.featured_image_path) : null,
    meta_title: row.meta_title,
    meta_description: row.meta_description,
    // A page has no excerpt, so its share cards fall back to the start of its
    // body rather than to nothing.
    ...seoFor(row, storage, plainText(row.content ?? '', 160) || null),
    published_at: iso(row.created_at),
    updated_at: row.updated_at
  }))
}

/**
 * The author columns a post query joins, as one object.
 *
 * Returns null when the join produced no author at all, which the shape
 * documents: a post whose account was deleted still has words worth serving.
 */
export function shapeAuthor(
  row: PostRow,
  storage: Storage | null
): PublicPost['author_profile'] {
  if (row.author_id === null || row.author_id === undefined) return null

  return {
    id: row.author_id,
    name: row.author_name ?? '',
    slug: row.author_slug,
    bio: row.author_bio,
    website: row.author_website,
    avatar_url:
      row.author_avatar_path && storage ? mediaUrl(storage, row.author_avatar_path) : null
  }
}

/** Author archive rows, with avatars resolved and counts made numbers. */
export async function shapeAuthors(rows: AuthorRow[]): Promise<PublicAuthor[]> {
  const storage = rows.some((row) => row.avatar_path) ? await getStorage() : null

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    bio: row.bio,
    website: row.website,
    avatar_url: row.avatar_path && storage ? mediaUrl(storage, row.avatar_path) : null,
    // Postgres returns bigint counts as strings rather than lose precision.
    post_count: Number(row.post_count) || 0
  }))
}

/**
 * The content in the requested format, and the format actually returned.
 *
 * `content` is the Markdown source and is always present; `content_html` is a
 * cache of it that can be missing on rows written before rendering existed
 * (the column arrived in migration 017). Two wrong answers were available
 * there: return an empty string, losing the post silently, or return Markdown
 * while labelling it HTML, which a consumer would inject into a page as markup.
 *
 * So it falls back to the source *and* says so. A consumer that cares can check
 * `format`; one that does not still gets the words. Running
 * `basicben content:rerender` fills the cache and the fallback stops firing.
 */
export function contentFor(
  markdown: string,
  html: string | null,
  format: ContentFormat
): { content: string; format: ContentFormat } {
  if (format === 'markdown') return { content: markdown, format: 'markdown' }

  if (html) return { content: html, format: 'html' }

  return { content: markdown, format: 'markdown' }
}

/** A post's custom field values, limited to what its type declares now. */
export function fieldsFor(types: ContentTypeRecord[], row: PostRow): Record<string, unknown> {
  const type = types.find((candidate) => candidate.key === (row.post_type || 'post'))
  if (!type || !type.supports.custom_fields) return {}
  return publicFieldValues(type.fields, row.fields)
}

/** Custom terms for a page of posts, in one query, grouped by taxonomy key. */
export async function customTerms(
  db: { all: (sql: string, params?: unknown[]) => Promise<unknown[]> },
  ids: number[],
  placeholders: string
): Promise<Map<number, PublicPost['terms']>> {
  const rows = (await db.all(
    `SELECT tr.post_id, taxonomies.key AS taxonomy, terms.id, terms.name, terms.slug
     FROM term_relationships tr
     JOIN terms ON terms.id = tr.term_id
     JOIN taxonomies ON taxonomies.id = terms.taxonomy_id
     WHERE taxonomies.is_public = 1 AND tr.post_id IN (${placeholders})
     ORDER BY terms.name ASC`,
    ids
  )) as Array<{ post_id: number; taxonomy: string; id: number; name: string; slug: string }>

  const byPost = new Map<number, PublicPost['terms']>()
  for (const row of rows) {
    const terms = byPost.get(Number(row.post_id)) ?? {}
    ;(terms[row.taxonomy] ??= []).push({ id: Number(row.id), name: row.name, slug: row.slug })
    byPost.set(Number(row.post_id), terms)
  }
  return byPost
}
