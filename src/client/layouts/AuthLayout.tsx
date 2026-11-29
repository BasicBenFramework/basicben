import { CSSProperties, ReactNode, useEffect } from 'react'
import { SiteMark } from '../components/SiteMark.tsx'
import { AppearanceSwitch, useAppearance } from '../components/admin/Appearance.tsx'
import { accentVars, useBrandDocument, useNoindex, useSite } from '../hooks/useSite.ts'
import { localeOverride, setLocale, useT } from '../i18n/index.ts'

/**
 * Sign-in, registration, password reset and invitations: one card on a
 * patterned backdrop, under the site's own logo, name and tagline
 * (Settings → Site Identity). Drawn with the admin's stylesheet and tokens
 * (`.admin-auth` in admin.css), and the admin's light/dark choice, so signing
 * in and the screen it leads to look like one product. The accent colour,
 * when set, tints the backdrop's glow and the primary button. The pages are in
 * the admin's languages (src/client/i18n), chosen as described below.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  const [appearance, setAppearance, themeAttr] = useAppearance()
  const site = useSite()
  useBrandDocument(site)
  useNoindex()
  useT() // re-render the page when its language arrives

  // Nobody is signed in here, so there is no admin session to say which
  // language: this browser's own choice, then the site's Admin language, then
  // the browser's language. setLocale falls back to English for one the admin
  // does not have.
  useEffect(() => {
    if (!site) return
    const browser = typeof navigator !== 'undefined' ? navigator.language : null
    void setLocale(localeOverride() ?? site.admin_locale ?? browser)
  }, [site])

  const name = site?.site_name || 'BasicBen'

  return (
    <div className="admin-auth" data-theme={themeAttr} style={accentVars(site) as CSSProperties}>
      <header className="admin-auth-header">
        <AppearanceSwitch value={appearance} onChange={setAppearance} />
      </header>

      <main className="admin-auth-main">
        <div className="admin-auth-brand" title={name}>
          <SiteMark site={site} className="admin-auth-mark" />
          <span className="admin-auth-name">{name}</span>
        </div>
        {site?.login_tagline && <p className="admin-auth-tagline">{site.login_tagline}</p>}

        <div className="admin-auth-card">{children}</div>
      </main>
    </div>
  )
}
