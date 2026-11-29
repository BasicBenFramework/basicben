/**
 * Everything a feature in `src/features/` may use from the CMS.
 *
 * A feature imports from its own folder, from `@basicbenframework/core/*`,
 * and from here — nothing deeper. tests/feature-boundary.test.js enforces it.
 * The point is that the CMS can move its internals around (it just did) and
 * only this file has to follow; and that what features depend on is a list
 * someone can read, rather than whatever grep finds.
 *
 * Each export is here because a feature uses it today. Adding one is a
 * decision about the CMS's surface, not a convenience: prefer a registry on
 * the Host (src/host/index.ts) when a feature needs to *add* something, and
 * an export here when it needs to *read* or *reuse* something.
 *
 * Internal API, like the host: it may change in any release.
 */

// --- Plugging in --------------------------------------------------------------

export type { Feature, Host, Router, HealthContext, HealthCheckFn } from './index.ts'
export type { FeatureManifest, FeaturePage } from './manifest.ts'
export { CMS_HOOKS } from './hooks.ts'
export { cronAuthorized } from './cron.ts'
export type { Request, Response } from '../types/index.ts'
/** The admin's translation dictionaries, for a feature's `i18n/*.ts`. A type only. */
export type { Dictionary } from '../client/i18n/index.ts'

// --- Requests: authentication and rate limits ---------------------------------

export { auth } from '../middleware/auth.ts'
export { store, clientIp, addressIn, emailSendLimiter, publicApiLimit } from '../middleware/rate-limits.ts'

// --- The site: configuration, settings, URLs, mail ----------------------------

export { configValue, refreshConfig } from '../site/config.ts'
export { publicSiteLocked } from '../site/public-site.ts'
export { readAppShell } from '../site/app-shell.ts'
export { checks, type SettingDefinition } from '../site/site-settings.ts'
export { siteUrl, appUrl } from '../site/site.ts'
/** The site's mail/ first, then the CMS's. */
export { renderMail } from '../site/mail-templates.ts'

// --- Operations ---------------------------------------------------------------

export { check } from '../ops/health.ts'
export { recordHeartbeat } from '../ops/heartbeat.ts'
export { inBackground } from '../services/background.ts'
export { publishDueOpportunistically } from '../services/publish-due.ts'
export { guardWrite } from '../services/write-hooks.ts'

// --- Content: models and the public read surface ------------------------------

export { Settings, type PublicSiteInfo } from '../models/Settings.ts'
export { Post } from '../models/Post.ts'
export { Menu } from '../models/Menu.ts'
export { Redirect } from '../models/Redirect.ts'
export { Taxonomy } from '../models/Taxonomy.ts'
export { ContentType, type ContentTypeRecord, type FieldDefinition } from '../models/ContentType.ts'
export { PublicContent, type PublicPost, type PublicPage, type PublicAuthor } from '../models/PublicContent.ts'
export type { ResponsiveImage } from '../models/images.ts'
export { insertRow } from '../models/insert-row.ts'
export { livePost, parseStoredTimestamp } from '../models/visibility.ts'
export { paginationFrom, meta } from '../models/pagination.ts'
export {
  POST_ROUTE_BASE, RESERVED_ROUTE_SEGMENTS, normalizeRedirectSource,
  entryPath, pagePath, categoryPath, tagPath, authorPath, termPath
} from '../models/content-paths.ts'
