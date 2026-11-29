import { configValue } from './config.ts'

/**
 * The public site's origin, for links a feed, sitemap or robots.txt hands out.
 *
 * From configuration, never from the request. The Host header is whatever the
 * client sent, and these responses are cached — one request with a forged Host
 * would poison every reader's feed with links to somewhere else.
 *
 * SITE_URL (or the Site URL setting, see site/config.ts) is the public site
 * when it is separate from this app (a headless front end); APP_URL otherwise. The request is consulted only outside
 * production, so a local checkout works without either.
 */
export function siteUrl(req?: { headers?: Record<string, unknown> }): string {
  const configured = configValue('SITE_URL') || process.env.APP_URL
  if (configured) return configured.replace(/\/+$/, '')

  if (process.env.NODE_ENV !== 'production') {
    const host = req?.headers?.host
    if (typeof host === 'string' && /^[a-z0-9.\-:\[\]]+$/i.test(host)) return `http://${host}`
    return 'http://localhost:3000'
  }

  return ''
}

/**
 * This app's own origin, for links into the admin and the API that mail hands
 * out (verification, password reset, invitations, unsubscribe). APP_URL, with
 * any trailing slash removed so `${appUrl()}/path` never doubles it.
 */
export function appUrl(): string {
  return (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '')
}
