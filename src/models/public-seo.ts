/**
 * What a share card, a search engine and a consumer on another origin see of
 * a post or page: absolute media URLs, ISO timestamps, the Open Graph and
 * Twitter cards with every fallback applied, and schema.org JSON-LD.
 *
 * The public content API's shapers (public-shapes.ts) call these.
 */

import { absoluteUrl } from '@basicbenframework/core/storage'
import { parseStoredTimestamp } from './visibility.ts'
import { responsiveImage } from './images.ts'
import { siteUrl } from '../site/site.ts'
import { isGated } from '../services/gating.ts'
import { entryPath } from './content-paths.ts'
import type { ContentTypeRecord } from './ContentType.ts'
import type { SocialCard } from './PublicContent.ts'
import type { PostRow, SeoRow } from './public-shapes.ts'

/** Warned about once per process; a per-request warning would be a log flood. */
let warnedAboutRelativeMedia = false

/**
 * A media URL a consumer somewhere else can actually fetch.
 *
 * The adapter method is `publicUrl`. This surface called `storage.url`, which
 * neither adapter has ever defined, so every media read and every post carrying
 * a featured image threw a TypeError. It went unnoticed because the smoke test
 * only ever checked that a `content:read` token is refused `/api/v1/media` —
 * a scope failure returns before the controller runs.
 *
 * The URL is then resolved against `APP_URL`, because the local driver serves
 * from the app's own origin and returns `/uploads/...`. That is correct for the
 * bundled frontend and meaningless to a static build on another host. Refusing
 * to serve media at all under the local driver was the other option; it makes
 * the same-origin case worse and tells the consumer nothing, where an absolute
 * URL at least works whenever the app is reachable.
 */
export function mediaUrl(storage: { publicUrl: (key: string) => string }, path: string): string {
  const url = absoluteUrl(storage.publicUrl(path))

  if (!warnedAboutRelativeMedia && url.startsWith('/')) {
    warnedAboutRelativeMedia = true
    console.warn(
      `[api] Serving relative media URLs (${url}). A consumer on another origin ` +
        'cannot resolve them — set APP_URL, or configure object storage with a publicUrl.'
    )
  }

  return url
}

export type Storage = { publicUrl: (key: string) => string }

/** A stored timestamp as ISO 8601 UTC, whichever form the driver returned. */
export function iso(value: string): string {
  const time = parseStoredTimestamp(value)
  return Number.isNaN(time) ? value : new Date(time).toISOString()
}

export function routeBaseOf(types: ContentTypeRecord[], key: string | null): string | null {
  if (!key || key === 'post') return null
  return types.find((type) => type.key === key)?.route_base ?? null
}

/**
 * The featured image, the share cards and the indexing flags.
 *
 * Every fallback is applied here so a consumer can render tags straight from
 * the response: an og title falls back to the meta title and then the title,
 * a twitter card falls back to the og card, and a card image falls back to
 * the featured image.
 */
export function seoFor(
  row: SeoRow & { title: string; meta_title: string | null; meta_description: string | null; featured_image_path: string | null },
  storage: Storage,
  excerpt: string | null
) {
  const featuredUrl = row.featured_image_path ? mediaUrl(storage, row.featured_image_path) : null
  const featured = responsiveImage(featuredUrl, {
    width: row.featured_image_width,
    height: row.featured_image_height,
    alt: row.featured_image_alt
  })

  const og: SocialCard = {
    title: row.og_title || row.meta_title || row.title,
    description: row.og_description || row.meta_description || excerpt || null,
    image_url: row.og_image_path ? mediaUrl(storage, row.og_image_path) : featuredUrl
  }

  const twitter: SocialCard = {
    title: row.twitter_title || og.title,
    description: row.twitter_description || og.description,
    image_url: row.twitter_image_path ? mediaUrl(storage, row.twitter_image_path) : og.image_url
  }

  return {
    featured_image: featured,
    og,
    twitter,
    canonical_url: row.canonical_url || null,
    noindex: Boolean(Number(row.noindex ?? 0))
  }
}

/** schema.org BlogPosting for a post, for a front end to embed as JSON-LD. */
export function blogPosting(row: PostRow, storage: Storage, types: ContentTypeRecord[] = []): Record<string, unknown> {
  const site = siteUrl()
  const image = row.og_image_path
    ? mediaUrl(storage, row.og_image_path)
    : row.featured_image_path ? mediaUrl(storage, row.featured_image_path) : undefined

  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: row.meta_title || row.title,
    ...(row.meta_description || row.excerpt ? { description: row.meta_description || row.excerpt } : {}),
    ...(image ? { image } : {}),
    datePublished: iso(row.publish_at ?? row.created_at),
    dateModified: iso(row.updated_at),
    ...(row.author_name
      ? {
          author: {
            '@type': 'Person',
            name: row.author_name,
            ...(row.author_slug && site ? { url: `${site}/author/${row.author_slug}` } : {})
          }
        }
      : {}),
    // `entryPath` gives a plain post `/blog/:slug` exactly as before, and a
    // custom type its own route base.
    ...(site ? { mainEntityOfPage: row.canonical_url || `${site}${entryPath(routeBaseOf(types, row.post_type), row.slug, row.id)}` } : {}),
    // Members-only: say so, as Google asks of paywalled content, so a page
    // that shows crawlers only the excerpt is not read as cloaking.
    ...(isGated(row.visibility) ? { isAccessibleForFree: false } : {})
  }
}
