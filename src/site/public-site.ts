/**
 * Whether this app has a public site, decided at run time.
 *
 * Headless is a setting, not a way of setting a site up. Every site ships with
 * the same deploy files and the theme in its feature list, and the theme's
 * setting (Settings → Public site) says whether this app renders pages or
 * leaves them to a front end elsewhere. Three answers:
 *
 * - `theme`: this app renders the public site (the theme feature is on).
 * - `headless`: a separate front end renders it from the content API. Feeds,
 *   the sitemap and oEmbed still answer; this host has no pages of its own.
 * - `off`: DISABLE_PUBLIC_SITE=true, the operator's lock. No theme, no feeds,
 *   no sitemap, and the setting cannot change it.
 *
 * The host does not know which feature renders pages. A feature that does
 * registers a renderer (`host.publicSite.renderer`), and asking it is how the
 * core finds out — robots.txt, the admin's "View site" link and `/api/site`
 * all come through here.
 */
import { configValue } from './config.ts'

export type PublicSiteMode = 'theme' | 'headless' | 'off'

type Renderer = () => Promise<boolean>

let renderer: Renderer | null = null

/** A feature that renders the public site says when it is on. One per site. */
export function setPublicSiteRenderer(next: Renderer): void {
  if (renderer) throw new Error('A public site renderer is already registered')
  renderer = next
}

/** For tests. */
export function resetPublicSiteRenderer(): void {
  renderer = null
}

/** DISABLE_PUBLIC_SITE: no public site whatever the settings say. */
export function publicSiteLocked(): boolean {
  return process.env.DISABLE_PUBLIC_SITE === 'true'
}

export async function publicSiteMode(): Promise<PublicSiteMode> {
  if (publicSiteLocked()) return 'off'
  try {
    return renderer && (await renderer()) ? 'theme' : 'headless'
  } catch {
    return 'headless'
  }
}

/**
 * Where "View site" goes: `/` when this app renders the site, the front end's
 * address when it is somewhere else, and nowhere otherwise.
 *
 * A headless site whose SITE_URL is unset, or is this app's own address, has
 * no pages anyone could be sent to — `/` here is the dashboard.
 */
export async function publicSiteLink(mode?: PublicSiteMode): Promise<string | null> {
  const current = mode ?? (await publicSiteMode())
  if (current === 'off') return null
  if (current === 'theme') return '/'

  const front = (configValue('SITE_URL') || '').replace(/\/+$/, '')
  const own = (process.env.APP_URL || '').replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(front) || front === own) return null
  return front
}
