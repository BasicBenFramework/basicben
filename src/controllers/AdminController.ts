/**
 * Admin surface extension points.
 *
 * `admin.menu`, `admin.dashboard` and `admin.init` were declared as hooks and
 * fired by nothing, so there was no way to add a nav item or a dashboard
 * panel.
 *
 * They fire **here**, on the server, rather than in the React admin — which
 * matters more than it looks. The hook registry is a singleton per JavaScript
 * realm, and the browser is a different realm from the server. `src/hooks.ts`
 * is imported by the server entry, so its listeners are on that registry; a hook
 * fired in the browser would consult an empty one and find nothing. So the
 * admin UI asks the server what to render, and the server is where listeners are.
 */

import { hooks } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { can } from '@basicbenframework/core/auth/permissions'
import { Post } from '../models/Post.ts'
import { Page } from '../models/Page.ts'
import { Comment } from '../models/Comment.ts'
import { Media } from '../models/Media.ts'
import { Settings } from '../models/Settings.ts'
import { withFeaturePages } from '../host/menu.ts'
import { enabledManifests } from '../host/index.ts'
import type { Request, Response } from '../types/index.ts'

/**
 * The menu the admin ships with. Listeners filter it, they do not replace it.
 *
 * `section` is the heading an item sits under in the sidebar. Ten flat links
 * read as a list to be scanned; grouped, the shape of the admin is visible from
 * the nav — what you write, what you configure, and what is yours. An item
 * without a section sits at the top with the dashboard.
 *
 * The client keeps an identical copy as its fallback, and a test fails when the
 * two disagree — a difference is not a fallback, it is a flicker on every
 * navigation.
 */
const CORE_MENU = [
  { path: '/admin', label: 'Dashboard', icon: '📊' },
  { path: '/admin/posts', label: 'Posts', icon: '📝', section: 'Content' },
  { path: '/admin/pages', label: 'Pages', icon: '📄', section: 'Content' },
  { path: '/admin/categories', label: 'Categories', icon: '📁', section: 'Content' },
  { path: '/admin/tags', label: 'Tags', icon: '🏷️', section: 'Content' },
  { path: '/admin/taxonomies', label: 'Taxonomies', icon: '🗃️', section: 'Content', capability: 'settings.manage' },
  { path: '/admin/comments', label: 'Comments', icon: '💬', section: 'Content' },
  { path: '/admin/media', label: 'Media', icon: '🖼️', section: 'Content' },
  { path: '/admin/snippets', label: 'Snippets', icon: '🧩', section: 'Content', capability: 'post.publish' },
  { path: '/admin/tokens', label: 'API tokens', icon: '🔑', section: 'Site' },
  { path: '/admin/settings', label: 'Settings', icon: '⚙️', section: 'Site' },
  { path: '/admin/content-types', label: 'Content types', icon: '🗂️', section: 'Site', capability: 'settings.manage' },
  { path: '/admin/navigation', label: 'Navigation', icon: '🧭', section: 'Site', capability: 'settings.manage' },
  { path: '/admin/redirects', label: 'Redirects', icon: '↪️', section: 'Site', capability: 'settings.manage' },
  // Gated: only someone who can manage accounts is shown the way to them. The
  // routes behind it refuse everyone else regardless — this is presentation.
  { path: '/admin/users', label: 'Users', icon: '👥', section: 'Site', capability: 'user.manage' },
  { path: '/admin/tools', label: 'Tools', icon: '🧰', section: 'Site', capability: 'user.manage' },
  { path: '/admin/health', label: 'Site health', icon: '🩺', section: 'Site', capability: 'user.manage' },
  // Where an author edits their own byline. It lives outside /admin because it
  // is the one screen every account has, admin area or not — but the people
  // writing posts are in here, so the way to it has to be too.
  { path: '/admin/profile', label: 'Profile', icon: '👤', section: 'Account' }
]

/**
 * Core's menu with each enabled feature's pages placed in it. A function, as
 * this module loads before the server registers the site's features.
 */
function defaultMenu() {
  return withFeaturePages(CORE_MENU, enabledManifests())
}

interface MenuItem {
  path: string
  label: string
  icon?: string
  /** The heading it sits under. Omitted items sit at the top, ungrouped. */
  section?: string
  /** Shown only to someone who holds this. Omitted means everyone. */
  capability?: string
}

export const AdminController = {
  /**
   * The admin navigation, after listeners have had their say.
   *
   * @example
   * hooks.on('admin.menu', (items) => [
   *   ...items,
   *   { path: '/admin/seo', label: 'SEO', icon: '🔍', section: 'Site' }
   * ])
   *
   * An item joins the section it names, wherever in the list it is added, and
   * creates that heading if it is a new one. Leave `section` off and it sits at
   * the top beside the dashboard.
   */
  async menu(req: Request, res: Response) {
    const fallback = defaultMenu()
    const items = await hooks.filter(CMS_HOOKS.ADMIN_MENU, [...fallback], { req })

    // A listener that returns something that is not a list should not blank the
    // navigation — it should be ignored.
    const menu = Array.isArray(items) ? items : fallback

    res.json({
      // The admin's default language; see src/client/i18n. Here rather than
      // a request of its own because every admin screen already makes this one.
      locale: (await Settings.get('admin_locale')) || null,
      menu: menu.filter(
        (item: MenuItem) =>
          item && typeof item.path === 'string' && typeof item.label === 'string' &&
          // After the listeners, so an item a hook adds can be gated the same
          // way by naming a capability.
          (!item.capability || can(req.user ?? null, item.capability))
      )
    })
  },

  /**
   * Dashboard statistics, and any panels listeners contribute.
   *
   * @example
   * hooks.on('admin.dashboard', (data) => ({
   *   ...data,
   *   panels: [...data.panels, { title: 'Search', body: '…' }]
   * }))
   */
  async dashboard(req: Request, res: Response) {
    const [posts, pages, pendingComments, mediaStats] = await Promise.all([
      Post.findByUser(req.userId as number),
      Page.all(),
      Comment.countPending(),
      Media.getStats()
    ])

    const data = await hooks.filter(CMS_HOOKS.ADMIN_DASHBOARD, {
      stats: {
        posts: posts.length,
        pages: pages.length,
        pendingComments,
        media: mediaStats?.total ?? 0
      },
      recentPosts: posts.slice(0, 5),
      panels: [] as Array<Record<string, unknown>>
    }, { req })

    res.json(data)
  },

  /**
   * Fired once when the admin UI boots, so a listener can register or warm
   * anything it needs before the first screen renders.
   */
  async init(req: Request, res: Response) {
    await hooks.fire(CMS_HOOKS.ADMIN_INIT, { userId: req.userId, req })

    res.json({ ok: true })
  }
}
