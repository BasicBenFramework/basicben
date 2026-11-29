import { useState, useEffect, FormEvent, ChangeEvent } from 'react'
import { useAuth, useNavigate, useParams } from '@basicbenframework/core/client'
import { api } from '../lib/api.ts'
import { useToast } from '../contexts/ToastContext.tsx'
import { useT } from '../i18n/index.ts'

interface InvitationInfo {
  email: string
  name: string | null
  role: string
  siteName: string
}

interface AuthResponse {
  token: string
  user: { id: number; name: string; email: string }
}

/**
 * Accept an invitation: the address is fixed, the name and password are theirs.
 *
 * Reachable whatever DISABLE_REGISTRATION and DISABLE_PUBLIC_SITE say — on a
 * closed site this is the only way a new person gets an account, and it is an
 * admin who opened the door.
 */
export function AcceptInvite() {
  const { setUser } = useAuth()
  const navigate = useNavigate()
  const params = useParams()
  const { t } = useT()

  // The built-in roles by name, as the Users screen shows them; a role the
  // server adds later shows as it is.
  const ROLE_LABELS: Record<string, string> = {
    admin: t('Admin'),
    editor: t('Editor'),
    author: t('Author'),
    contributor: t('Contributor'),
    subscriber: t('Subscriber')
  }
  const toast = useToast()
  const [info, setInfo] = useState<InvitationInfo | null>(null)
  const [invalid, setInvalid] = useState<string | null>(null)
  const [form, setForm] = useState({ name: '', password: '' })
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    api.get<InvitationInfo>(`/api/invitations/${encodeURIComponent(params.token ?? '')}`)
      .then((data) => {
        setInfo(data)
        setForm((current) => ({ ...current, name: data.name ?? '' }))
      })
      .catch((err) => setInvalid((err as Error).message))
  }, [params.token])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const data = await api.post<AuthResponse>(
        `/api/invitations/${encodeURIComponent(params.token ?? '')}/accept`,
        form
      )
      // Stored exactly as sign-in stores it, so the rest of the app cannot
      // tell an accepted invitation from a login.
      localStorage.setItem('token', data.token)
      setUser(data.user)
      toast.success(t('Welcome aboard!'))
      navigate('/admin')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  if (invalid) {
    return (
      <div>
        <h1 className="admin-auth-title">{t('Invitation unavailable')}</h1>
        <p className="admin-auth-lead">{invalid} {t('Ask whoever invited you to send another.')}</p>
        <p className="admin-auth-footer">
          <button type="button" onClick={() => navigate('/login')} className="admin-text-btn">{t('Go to sign in')}</button>
        </p>
      </div>
    )
  }

  if (!info) {
    return <div className="admin-loading">{t('Loading…')}</div>
  }

  return (
    <div>
      <h1 className="admin-auth-title">{t('Join {site}', { site: info.siteName })}</h1>
      <p className="admin-auth-lead">
        {t('You’ve been invited with the {role} role. Set up your account for {email}.', { role: ROLE_LABELS[info.role] ?? info.role, email: info.email })}
      </p>
      <form onSubmit={handleSubmit} className="admin-auth-form">
        <input className="admin-input" type="email" value={info.email} disabled readOnly aria-label={t('Email')} />
        <input className="admin-input" placeholder={t('Name')} aria-label={t('Name')} required minLength={2} value={form.name} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, name: e.target.value })} />
        <input className="admin-input" type="password" placeholder={t('Password')} aria-label={t('Password')} required minLength={8} autoComplete="new-password" value={form.password} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, password: e.target.value })} />
        <button type="submit" disabled={loading} className="admin-btn admin-btn-primary admin-btn-block">{loading ? '…' : t('Create account')}</button>
      </form>
    </div>
  )
}
