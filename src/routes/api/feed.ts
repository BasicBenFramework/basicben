import { FeedController } from '../../controllers/FeedController.ts'
import type { Router } from '../../host/index.ts'
import { publicSiteLocked } from '../../site/public-site.ts'

export default (router: Router) => {
  // RSS, JSON Feed and the sitemap describe *this* app's public site. With
  // DISABLE_PUBLIC_SITE that site does not exist, so they are not registered:
  // a feed advertising pages that render nothing, and a sitemap inviting
  // search engines to index them, are worse than absent.
  //
  // The content API at /api/v1 is unaffected — a headless consumer reads that,
  // and serving one is the whole point of running in this mode.
  //
  // A site that is merely headless (Settings → Public site is off) keeps
  // them: its front end has pages, and these describe them at SITE_URL.
  if (publicSiteLocked()) return

  router.get('/feed.xml', FeedController.rss)
  router.get('/feed.json', FeedController.json)
  router.get('/sitemap.xml', FeedController.sitemap)
  router.get('/robots.txt', FeedController.robots)
}
