import { useState, FormEvent, ChangeEvent } from 'react'
import { useNavigate } from '@basicbenframework/core/client'
import { api } from '../lib/api.ts'
import { useToast } from '../contexts/ToastContext.tsx'
import { useT } from '../i18n/index.ts'

/**
 * Ask for a password reset link.
 *
 * The server gives the same answer for every address, so this page does too:
 * it shows the server's message and nothing else. Saying "check your inbox"
 * only when the account exists would undo the point.
 */
export function ForgotPassword() {
  const navigate = useNavigate()
  const { t } = useT()
  const toast = useToast()
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState<string | null>(null)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const data = await api.post<{ message: string }>('/api/auth/forgot-password', { email })
      setSent(data.message)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <h1 className="admin-auth-title">{t('Reset your password')}</h1>
      {sent ? (
        <p className="admin-auth-lead">{sent}</p>
      ) : (
        <>
          <p className="admin-auth-lead">{t('We’ll email you a link to choose a new one')}</p>
          <form onSubmit={handleSubmit} className="admin-auth-form">
            <input className="admin-input" type="email" placeholder={t('Email')} aria-label={t('Email')} required value={email} onChange={(e: ChangeEvent<HTMLInputElement>) => setEmail(e.target.value)} />
            <button type="submit" disabled={loading} className="admin-btn admin-btn-primary admin-btn-block">{loading ? '…' : t('Send reset link')}</button>
          </form>
        </>
      )}
      <p className="admin-auth-footer">
        <button type="button" onClick={() => navigate('/login')} className="admin-text-btn">{t('Back to sign in')}</button>
      </p>
    </div>
  )
}
