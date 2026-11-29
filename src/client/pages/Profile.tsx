import { useState, useEffect, FormEvent, ChangeEvent, useRef } from 'react'
import { useAuth } from '@basicbenframework/core/client'
import AdminLayout from '../layouts/AdminLayout.tsx'
import { api } from '../lib/api.ts'
import { useMediaLibrary } from '../hooks/useMediaLibrary.ts'
import { useToast } from '../contexts/ToastContext.tsx'
import { SecurityCard } from '../components/admin/SecurityCard.tsx'
import { useT, ADMIN_LOCALES, localeOverride, chooseLocale, applySiteLocale } from '../i18n/index.ts'

/**
 * The account and the author profile, which are the same record.
 *
 * Everything below the address is what a reader sees: the biography under a
 * byline, the link on an author archive, the face beside a post. The account
 * half — the password, the role — stays where it was.
 */
interface ProfileUser {
  id: number
  name: string
  email: string
  slug?: string | null
  bio?: string | null
  website?: string | null
  avatar_id?: number | null
  avatar_url?: string | null
}

interface ProfileResponse {
  user: ProfileUser
}

export function Profile() {
  const { user, setUser } = useAuth()
  const toast = useToast()
  const { t } = useT()
  const library = useMediaLibrary()
  const fileInput = useRef<HTMLInputElement>(null)

  const [form, setForm] = useState({
    name: user?.name || '',
    email: user?.email || '',
    slug: '',
    website: '',
    bio: ''
  })
  const [avatar, setAvatar] = useState<{ id: number | null; url: string | null }>({
    id: null,
    url: null
  })
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '' })
  // The address the account has now, to tell whether the form is changing it.
  const [savedEmail, setSavedEmail] = useState(user?.email || '')
  const [emailPassword, setEmailPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  // This browser's admin language; '' follows the site's setting.
  const [adminLocale, setAdminLocale] = useState(() => localeOverride() ?? '')
  const [siteLocale, setSiteLocale] = useState<string | null>(null)

  // `useAuth` carries the name and the address and nothing else, so the profile
  // is fetched rather than assumed — otherwise the first save would post empty
  // strings over a biography the user had already written.
  useEffect(() => {
    api<ProfileResponse>('/api/profile')
      .then(data => {
        setForm({
          name: data.user.name || '',
          email: data.user.email || '',
          slug: data.user.slug || '',
          website: data.user.website || '',
          bio: data.user.bio || ''
        })
        setAvatar({ id: data.user.avatar_id ?? null, url: data.user.avatar_url ?? null })
        setSavedEmail(data.user.email || '')
      })
      .catch(() => {
        // The form still works from what the session knows; a failed profile
        // read should not leave the page blank.
      })
  }, [])

  // The site's admin language, so "Site default" goes back to it rather than
  // to English.
  useEffect(() => {
    api<{ locale?: string | null }>('/api/admin/menu')
      .then(data => {
        setSiteLocale(data?.locale ?? null)
        // The layout applies it too; applying it here as well costs nothing
        // and does not depend on which answer arrives first.
        void applySiteLocale(data?.locale)
      })
      .catch(() => {})
  }, [])

  const changeAdminLocale = (e: ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value
    setAdminLocale(value)
    void chooseLocale(value || null, siteLocale)
  }

  const updateProfile = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const data = await api<ProfileResponse>('/api/profile', {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          avatar_id: avatar.id,
          ...(form.email !== savedEmail ? { currentPassword: emailPassword } : {})
        })
      })
      const changed = (data as { emailChanged?: boolean }).emailChanged
      setUser({ ...user, ...data.user, ...(changed ? { email_verified: false } : {}) })
      setForm(prev => ({ ...prev, slug: data.user.slug || prev.slug }))
      setSavedEmail(data.user.email || '')
      setEmailPassword('')
      toast.success(changed ? t('Profile updated — check your new address for a verification link') : t('Profile updated'))
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  /**
   * Upload a picture and use it.
   *
   * The same three-step upload the media library runs — sign, PUT to storage,
   * confirm — because an avatar is a media row like any other and a second
   * upload path would drift from this one the first time either changed.
   */
  const chooseAvatar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''

    if (!file) return

    setUploading(true)
    try {
      const [uploaded] = await library.upload([file])

      if (!uploaded) throw new Error(t('The upload did not complete.'))

      setAvatar({ id: uploaded.id, url: uploaded.url || uploaded.path })
      toast.success(t('Picture uploaded — save to keep it'))
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setUploading(false)
    }
  }

  const changePassword = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const data = await api<{ token?: string }>('/api/profile/password', { method: 'PUT', body: JSON.stringify(pwForm) })
      // Changing the password ends every session, this one included; the
      // response carries its replacement.
      if (data?.token) localStorage.setItem('token', data.token)
      setPwForm({ currentPassword: '', newPassword: '' })
      toast.success(t('Password changed'))
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const initial = (form.name?.[0] || '?').toUpperCase()

  return (
    <AdminLayout title={t('Profile')}>
      <div className="admin-narrow">
        <div className="admin-card">
          <form onSubmit={updateProfile} className="admin-form-stack">
            <h2 className="admin-card-title">{t('Author profile')}</h2>

            <div className="admin-avatar-row">
              {avatar.url
                ? <img src={avatar.url} alt="" className="admin-avatar" />
                : <div className="admin-avatar admin-avatar-initial" aria-hidden="true">{initial}</div>}
              <div>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={chooseAvatar}
                />
                <div className="admin-actions">
                  <button type="button" className="admin-btn" onClick={() => fileInput.current?.click()} disabled={uploading}>
                    {uploading ? t('Uploading...') : avatar.url ? t('Change picture') : t('Add picture')}
                  </button>
                  {avatar.url && (
                    <button type="button" className="admin-btn admin-btn-ghost" onClick={() => setAvatar({ id: null, url: null })}>
                      {t('Remove')}
                    </button>
                  )}
                </div>
                <p className="admin-hint">{t('Shown on every post you write.')}</p>
              </div>
            </div>

            <input className="admin-input" placeholder={t('Name')} aria-label={t('Name')} required value={form.name} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, name: e.target.value })} />
            <input className="admin-input" type="email" placeholder={t('Email')} aria-label={t('Email')} required value={form.email} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, email: e.target.value })} />
            {form.email !== savedEmail && (
              <input
                className="admin-input"
                type="password"
                placeholder={t('Current password, to change your email')}
                aria-label={t('Current password, to change your email')}
                required
                value={emailPassword}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setEmailPassword(e.target.value)}
              />
            )}

            {/* The author archive segment. Blank asks for one derived from the
                name, which is how it was set at registration. */}
            <input
              className="admin-input"
              placeholder={t('Profile URL — leave blank to use your name')}
              aria-label={t('Profile URL — leave blank to use your name')}
              value={form.slug}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, slug: e.target.value })}
            />
            <input
              className="admin-input"
              type="url"
              placeholder={t('Website')}
              aria-label={t('Website')}
              value={form.website}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, website: e.target.value })}
            />
            <textarea
              className="admin-textarea"
              rows={4}
              placeholder={t('A short biography, shown under your byline')}
              aria-label={t('A short biography, shown under your byline')}
              value={form.bio}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setForm({ ...form, bio: e.target.value })}
            />

            <div>
              <button type="submit" className="admin-btn admin-btn-primary" disabled={loading}>{loading ? '...' : t('Save')}</button>
            </div>
          </form>
        </div>

        <div className="admin-card">
          <form onSubmit={changePassword} className="admin-form-stack">
            <h2 className="admin-card-title">{t('Change Password')}</h2>
            <input className="admin-input" type="password" placeholder={t('Current password')} aria-label={t('Current password')} required value={pwForm.currentPassword} onChange={(e: ChangeEvent<HTMLInputElement>) => setPwForm({ ...pwForm, currentPassword: e.target.value })} />
            <input className="admin-input" type="password" placeholder={t('New password')} aria-label={t('New password')} required minLength={8} value={pwForm.newPassword} onChange={(e: ChangeEvent<HTMLInputElement>) => setPwForm({ ...pwForm, newPassword: e.target.value })} />
            <div>
              <button type="submit" className="admin-btn admin-btn-primary" disabled={loading}>{loading ? '...' : t('Change Password')}</button>
            </div>
          </form>
        </div>

        <SecurityCard />

        {/* Applies at once and is kept in this browser, so it is not part of
            either form above. */}
        <div className="admin-card">
          <label htmlFor="admin-locale" className="admin-card-title" style={{ display: 'block', marginBottom: 12 }}>{t('Admin language')}</label>
          <select
            id="admin-locale"
            className="admin-select"
            value={adminLocale}
            onChange={changeAdminLocale}
          >
            <option value="">{t('Site default')}</option>
            {ADMIN_LOCALES.map(entry => <option key={entry.code} value={entry.code}>{entry.name}</option>)}
          </select>
          <p className="admin-hint">{t('Only on this browser. Leave on the site default to follow the site\'s setting.')}</p>
        </div>
      </div>
    </AdminLayout>
  )
}
