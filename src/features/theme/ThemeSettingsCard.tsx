import { useT } from '../../client/i18n/index.ts'
import { useSite } from '../../client/hooks/useSite.ts'
import type { SettingsSectionProps } from '../../client/host/index.ts'

const hint = { color: 'var(--fg-muted)', fontSize: '0.875rem', marginTop: '0.25rem' }

/**
 * Headless or not: whether this app renders the public site.
 *
 * The one switch for it. Every site ships with the same deploy files and the
 * theme in its feature list, so changing this needs no redeploy. Headless by
 * default. PUBLIC_THEME, when set, overrides it, and DISABLE_PUBLIC_SITE
 * locks it off.
 */
export default function ThemeSettingsCard({ values, onChange }: SettingsSectionProps) {
  const { t } = useT()
  const locked = useSite()?.public_site?.locked === true

  return (
    <div className="admin-card">
      <h3 className="admin-card-title">{t('Public site')}</h3>
      <div className="admin-form-group">
        <label className="admin-label" htmlFor="public_theme">{t('Who renders it')}</label>
        <select
          id="public_theme"
          name="public_theme"
          value={locked ? '' : (values.public_theme ?? '')}
          onChange={e => onChange({ public_theme: e.target.value })}
          className="admin-input"
          disabled={locked}
        >
          <option value="">{t('Headless — a separate front end, from the content API')}</option>
          <option value="ssr">{t('This app — the built-in server-rendered theme')}</option>
        </select>
        <p style={hint}>
          {locked
            ? t('Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.')
            : t('Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.')}
        </p>
      </div>
    </div>
  )
}
