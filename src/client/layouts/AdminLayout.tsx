import React, { useState, useEffect } from 'react'
import { api } from '../lib/api.ts'
import { useAuth, usePath } from '@basicbenframework/core/client'
import AdminIcon from '../components/admin/AdminIcons.tsx'
import { Link } from '../components/Link.tsx'
import { can } from '@basicbenframework/core/auth/permissions'
import { applySiteLocale, useT } from '../i18n/index.ts'
import { withFeaturePages } from '../../host/menu.ts'
import { enabledManifests } from '../host/index.ts'
import { accentVars, useBrandDocument, useNoindex, useSite } from '../hooks/useSite.ts'
import { AppearanceSwitch, useAppearance } from '../components/admin/Appearance.tsx'

interface MenuItem {
  path: string
  label: string
  icon?: string
  /** The heading it sits under. Omitted items sit at the top, ungrouped. */
  section?: string
  /** Shown only to someone who holds this. The server filters its copy too. */
  capability?: string
}

/*
  The menu comes from the server, because that is the realm hooks run in.
  Firing admin.menu in the browser would consult a registry nothing has
  registered with, so a listener could never add a nav item.

  The same list is hard-coded as a fallback: the sidebar must render even if the
  request fails, and it must not flash empty while the request is in flight.
  Keep the two in step — `admin-navigation.test.js` fails when they disagree,
  because a difference is not a fallback, it is a flicker. Profile was added to
  the server's list alone, so every navigation drew the sidebar without it and
  then put it back a moment later.
*/
const CORE_MENU: MenuItem[] = [
  { path: '/admin', label: 'Dashboard' },
  { path: '/admin/posts', label: 'Posts', section: 'Content' },
  { path: '/admin/pages', label: 'Pages', section: 'Content' },
  { path: '/admin/categories', label: 'Categories', section: 'Content' },
  { path: '/admin/tags', label: 'Tags', section: 'Content' },
  { path: '/admin/taxonomies', label: 'Taxonomies', section: 'Content', capability: 'settings.manage' },
  { path: '/admin/comments', label: 'Comments', section: 'Content' },
  { path: '/admin/media', label: 'Media', section: 'Content' },
  { path: '/admin/snippets', label: 'Snippets', section: 'Content', capability: 'post.publish' },
  { path: '/admin/tokens', label: 'API tokens', section: 'Site' },
  { path: '/admin/settings', label: 'Settings', section: 'Site' },
  { path: '/admin/content-types', label: 'Content types', section: 'Site', capability: 'settings.manage' },
  { path: '/admin/navigation', label: 'Navigation', section: 'Site', capability: 'settings.manage' },
  { path: '/admin/redirects', label: 'Redirects', section: 'Site', capability: 'settings.manage' },
  { path: '/admin/users', label: 'Users', section: 'Site', capability: 'user.manage' },
  { path: '/admin/tools', label: 'Tools', section: 'Site', capability: 'user.manage' },
  { path: '/admin/health', label: 'Site health', section: 'Site', capability: 'user.manage' },
  { path: '/admin/profile', label: 'Profile', section: 'Account' },
]

/** Core's menu with each enabled feature's pages placed in it, exactly as the server places them. */
function defaultMenu(): MenuItem[] {
  return withFeaturePages(CORE_MENU, enabledManifests())
}

/** Features' sidebar icons, from their manifests. */
const featureIconPaths = () => new Map(enabledManifests().flatMap((m) => (m.pages ?? []).filter((p) => p.iconPath).map((p) => [p.path, p.iconPath as string] as const)))

/*
  The last menu the server gave us, kept for the life of the tab.

  Every admin screen renders its own AdminLayout, so navigating unmounts this
  component and mounts a new one: state starts from the fallback again and the
  request is made again. Anything the server adds — a hook's item, Profile —
  therefore vanished and came back on every single navigation.

  Module scope rather than state, because the point is to survive the unmount.
  It is a cache of one request per tab, not a store; the fetch still runs, so a
  menu that changes underneath still arrives.
*/
let lastMenu: MenuItem[] | null = null

/**
 * The menu split into its sections, in the order they first appear.
 *
 * Grouped by name rather than by adjacency, so an item a hook appends joins the
 * heading it names instead of starting a second one with the same words. Items
 * without a section share the leading group, which has no heading at all — the
 * dashboard is not a category of one.
 */
function bySection(items: MenuItem[]): Array<{ title?: string; items: MenuItem[] }> {
  const groups: Array<{ title?: string; items: MenuItem[] }> = []

  for (const item of items) {
    const existing = groups.find((group) => group.title === item.section)

    if (existing) existing.items.push(item)
    else groups.push({ title: item.section, items: [item] })
  }

  return groups
}

interface AdminLayoutProps {
  children: React.ReactNode
  title?: string
  /** A line under the title saying what the page is for. */
  description?: string
  /** Buttons beside the title: the page's main action. */
  actions?: React.ReactNode
}

export default function AdminLayout({ children, title, description, actions }: AdminLayoutProps) {
  const { user, logout } = useAuth()
  const currentPath = usePath()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [appearance, setAppearance, themeAttr] = useAppearance()
  const { t } = useT()

  const handleLogout = () => {
    // `logout()` clears the token and navigates to the app's home path
    // (`/admin`, see src/routes/App.tsx) itself. This used to follow it with
    // navigate('/auth') — a route that has never existed, and the second
    // navigation won, so signing out of the admin landed on a 404. The home
    // path is behind the auth guard, which sends a signed-out visitor to /login.
    logout()
  }

  const [menuItems, setMenuItems] = useState<MenuItem[]>(() => lastMenu ?? defaultMenu())
  const [iconPaths] = useState(featureIconPaths)

  useEffect(() => {
    let cancelled = false

    api.get<{ menu: MenuItem[]; locale?: string | null }>('/api/admin/menu')
      .then((data) => {
        void applySiteLocale(data?.locale)
        if (Array.isArray(data?.menu) && data.menu.length > 0) {
          // Remembered across mounts, not merely across renders: see lastMenu.
          lastMenu = data.menu
          if (!cancelled) setMenuItems(data.menu)
        }
      })
      .catch(() => { /* the built-in menu is already showing */ })

    // Lets an admin.init listener do one-off setup before the first screen renders.
    api.post('/api/admin/init').catch(() => {})

    return () => { cancelled = true }
  }, [])

  // The site's name, logo and icon, and its accent colour for --accent
  // (Settings → Site Identity). Built-in colours until it sets one.
  const site = useSite()
  // The public site, when there is one: `/` when this app renders it, the
  // front end's address on a headless site. From the server, so flipping
  // Settings → Public site needs no rebuild. A new tab and a real request,
  // not a route change: in this app `/` is the dashboard.
  const viewSite = site?.public_site?.url ?? null
  useBrandDocument(site)
  useNoindex()
  const siteName = site?.site_name || 'BasicBen'

  return (
    <div className="admin-layout" data-theme={themeAttr} style={accentVars(site) as React.CSSProperties}>

      <aside className={`admin-sidebar ${sidebarOpen ? 'open' : 'closed'}`}>
        <div className="admin-sidebar-header">
          <Link href="/admin" className="admin-logo" title={siteName}>
            {site?.logo_url
              ? <img src={site.logo_url} alt="" className="admin-logo-image" />
              : <span className="admin-logo-mark">{siteName.trim().charAt(0).toUpperCase() || 'B'}</span>}
            {sidebarOpen && <span className="admin-logo-text">{siteName}</span>}
          </Link>
        </div>

        <nav className="admin-nav">
          {/* The fallback is a fixed list, so it is filtered here as well as on
              the server: otherwise a gated item would flash for everyone until
              the server's answer arrived without it. */}
          {bySection(menuItems.filter(item => !item.capability || can(user as any, item.capability))).map(group => (
            <div className="admin-nav-group" key={group.title ?? 'top'}>
              {/* Collapsed, the heading becomes the rule it already was: there
                  is no room for a word on a 56px rail, and a group of links
                  with nothing between them reads as one list again. CSS does
                  it rather than a second branch here, because the narrow-screen
                  breakpoint collapses the rail without touching this state. */}
              {group.title && (
                <div className="admin-nav-section">
                  <span className="admin-nav-section-label">{t(group.title)}</span>
                </div>
              )}

              {group.items.map(item => (
                <Link
                  key={item.path}
                  href={item.path}
                  className={`admin-nav-item ${currentPath === item.path ? 'active' : ''}`}
                  title={sidebarOpen ? undefined : t(item.label)}
                >
                  <AdminIcon path={item.path} fallback={item.icon} iconPath={iconPaths.get(item.path)} />
                  {sidebarOpen && <span className="admin-nav-label">{t(item.label)}</span>}
                </Link>
              ))}
            </div>
          ))}
        </nav>

        <div className="admin-sidebar-footer">
          {/* The content API's reference, for whoever builds a front end on
              it. Not in the menu, which is the server's list of screens. */}
          <Link
            href="/admin/api-reference"
            className={`admin-nav-item ${currentPath === '/admin/api-reference' ? 'active' : ''}`}
            title={sidebarOpen ? undefined : t('API reference')}
          >
            <AdminIcon path="/admin/api-reference" />
            {sidebarOpen && <span className="admin-nav-label">{t('API reference')}</span>}
          </Link>
          {viewSite && (
            <Link href={viewSite} target="_blank" rel="noopener" className="admin-nav-item" title={sidebarOpen ? undefined : t('View site')}>
              <AdminIcon name="site" />
              {sidebarOpen && <span className="admin-nav-label">{t('View site')}</span>}
            </Link>
          )}
          <button
            className="admin-nav-item"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            title={sidebarOpen ? t('Collapse sidebar') : t('Expand sidebar')}
            aria-label={sidebarOpen ? t('Collapse sidebar') : t('Expand sidebar')}
          >
            <svg
              className="admin-nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ transform: sidebarOpen ? 'none' : 'rotate(180deg)' }}
            >
              <path d="M15 6l-6 6 6 6" />
            </svg>
            {sidebarOpen && <span className="admin-nav-label">{t('Collapse')}</span>}
          </button>
        </div>
      </aside>

      <div className={`admin-main ${sidebarOpen ? '' : 'expanded'}`}>
        <header className="admin-header">
          <div className="admin-header-right">
            <AppearanceSwitch value={appearance} onChange={setAppearance} />

            <Link href="/admin/profile" className="admin-user" title={t('Profile')}>{user?.name || t('Admin')}</Link>
            <button className="admin-btn admin-btn-secondary" onClick={handleLogout}>
              {t('Log out')}
            </button>
          </div>
        </header>

        <main className="admin-content">
          {title && (
            <div className="admin-page-head">
              <div>
                <h1 className="admin-page-title">{title}</h1>
                {description && <p className="admin-page-description">{description}</p>}
              </div>
              {actions && <div className="admin-page-actions">{actions}</div>}
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  )
}
