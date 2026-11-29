/**
 * The reference public site: a server-rendered theme, and the oEmbed provider.
 *
 * Off by default, so a new site is headless until Settings → Public site says
 * otherwise. Delete this folder and run `node scripts/generate-features.js`,
 * and the core is headless for good: the content API, feeds and sitemap are
 * core and carry on. Listed last, because its `/:slug`
 * and `/:base/:slug` routes would catch any route mounted after them.
 */

import { themeRoutes } from './routes.ts'
import { themeEnabled } from './ThemeController.ts'
import { checks } from '../../host/sdk.ts'
import type { Feature } from '../../host/sdk.ts'

const theme: Feature = {
  name: 'theme',

  register(host) {
    host.settings.define({
      // Settings → Public site: this app renders it (`ssr`), or a front end
      // elsewhere does from the content API (blank: headless). The
      // PUBLIC_THEME environment variable, when set, wins: `ssr` or `off`.
      public_theme: { group: 'reading', check: checks.oneOf(['', 'ssr']) }
    })

    // How the core (robots.txt, /api/site, the admin's "View site") learns
    // whether there is a public site on this host.
    host.publicSite.renderer(themeEnabled)

    host.routes(themeRoutes)
  }
}

export default theme
