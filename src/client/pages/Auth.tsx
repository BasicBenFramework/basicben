import { useState, FormEvent, ChangeEvent } from 'react'
import { useAuth, useNavigate, usePath } from '@basicbenframework/core/client'
import { api } from '../lib/api.ts'
import { useToast } from '../contexts/ToastContext.tsx'
import { useRegistrationOpen } from '../hooks/useRegistrationOpen.ts'
import { passkeysSupported, passkeyError, signWithPasskey } from '../webauthn.ts'
import { useT } from '../i18n/index.ts'

interface AuthResponse {
  token: string
  user: {
    id: number
    name: string
    email: string
  }
  recoveryCodeUsed?: boolean
  recoveryCodesRemaining?: number
}

/** What a correct password gets when the account has a second factor. */
interface SecondStep {
  challenge: string
  /** 'passkey', 'totp', 'recovery' — what this account has enrolled. */
  methods: string[]
}

type LoginResponse = AuthResponse | ({ twoFactorRequired: true } & SecondStep)

export function Auth() {
  const { setUser } = useAuth()
  const navigate = useNavigate()
  const path = usePath()
  const { t } = useT()
  const toast = useToast()
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [loading, setLoading] = useState(false)
  // Set once the password is right and a second factor is still needed.
  const [second, setSecond] = useState<SecondStep | null>(null)
  const [code, setCode] = useState('')
  const [useRecovery, setUseRecovery] = useState(false)
  const isLogin = path === '/login'
  const registrationOpen = useRegistrationOpen()

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const endpoint = isLogin ? '/api/auth/login' : '/api/auth/register'
      const data = await api<LoginResponse>(endpoint, {
        method: 'POST',
        body: JSON.stringify(isLogin ? { email: form.email, password: form.password } : form)
      })
      // The password was right, but it is not a session on its own.
      if ('twoFactorRequired' in data) {
        setSecond({ challenge: data.challenge, methods: data.methods })
        setCode('')
        setUseRecovery(!data.methods.includes('totp') && data.methods.includes('recovery'))
        return
      }
      finish(data, isLogin ? t('Welcome back!') : t('Account created!'))
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const finish = (data: AuthResponse, message: string) => {
    localStorage.setItem('token', data.token)
    setUser(data.user)
    toast.success(message)
    if (data.recoveryCodeUsed) {
      toast.error(t('Recovery code used. {count} left — make new ones in Profile.', { count: data.recoveryCodesRemaining ?? 0 }))
    }
    navigate('/admin')
  }

  /** Back to the password: a spent or expired challenge cannot be retried. */
  const startOver = (message?: string) => {
    setSecond(null)
    setCode('')
    setForm({ ...form, password: '' })
    if (message) toast.error(message)
  }

  const submitCode = async (e: FormEvent) => {
    e.preventDefault()
    if (!second) return
    setLoading(true)
    try {
      // fetch rather than api(): a wrong code's refusal carries the fresh
      // challenge to try again with, which api() would throw away.
      const res = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge: second.challenge, code: code.trim() })
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) return finish(data as AuthResponse, t('Welcome back!'))

      if (data.challenge) {
        setSecond({ ...second, challenge: data.challenge })
        setCode('')
        toast.error(data.error || t('That code is not right.'))
      } else {
        // Locked, expired or spent: only the password again gets a new
        // challenge.
        startOver(data.error || t('That sign-in attempt has expired. Please start again.'))
      }
    } catch {
      toast.error(t('Unable to connect to server'))
    } finally {
      setLoading(false)
    }
  }

  /** A passkey instead of the password: the device's own passkey for this site. */
  const signInWithPasskey = async () => {
    setLoading(true)
    try {
      const { options, challengeHandle } = await api<{ options: unknown; challengeHandle: string }>('/api/auth/passkey/sign-in/options', { method: 'POST' })
      let response
      try {
        response = await signWithPasskey(options)
      } catch (err) {
        toast.error(passkeyError(err))
        return
      }
      const data = await api<AuthResponse>('/api/auth/passkey/sign-in', {
        method: 'POST',
        body: JSON.stringify({ challengeHandle, response })
      })
      finish(data, 'Welcome back!')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const submitPasskey = async () => {
    if (!second) return
    setLoading(true)
    try {
      // Asking for the options spends the login challenge, so a failure from
      // here on means signing in again.
      const { options, challengeHandle } = await api<{ options: unknown; challengeHandle: string }>('/api/auth/passkey/options', {
        method: 'POST',
        body: JSON.stringify({ challenge: second.challenge })
      })
      let response
      try {
        response = await signWithPasskey(options)
      } catch (err) {
        startOver(`${passkeyError(err)} ${t('Sign in again to retry.')}`)
        return
      }
      const data = await api<AuthResponse>('/api/auth/2fa/verify', {
        method: 'POST',
        body: JSON.stringify({ challengeHandle, response })
      })
      finish(data, 'Welcome back!')
    } catch (err) {
      startOver((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  if (second) {
    const hasPasskey = second.methods.includes('passkey') && passkeysSupported()
    const hasCode = second.methods.includes('totp') || second.methods.includes('recovery')

    return (
      <div>
        <h1 className="admin-auth-title">{t('Two-step verification')}</h1>
        <p className="admin-auth-lead">
          {hasCode
            ? useRecovery ? t('Enter one of your recovery codes.') : t('Enter the 6-digit code from your authenticator app.')
            : t('Confirm it’s you with your passkey.')}
        </p>

        {hasPasskey && (
          <div className="admin-auth-form">
            <button
              type="button"
              onClick={submitPasskey}
              disabled={loading}
              className={`admin-btn admin-btn-block ${hasCode ? '' : 'admin-btn-primary'}`}
            >
              {loading ? t('Waiting for your passkey…') : t('Use a passkey')}
            </button>
          </div>
        )}

        {hasPasskey && hasCode && <div className="admin-divider">{t('or')}</div>}

        {hasCode && (
          <form onSubmit={submitCode} className="admin-auth-form" style={hasPasskey ? { marginTop: 0 } : undefined}>
            <div>
              <label htmlFor="auth-code" className="admin-label">{useRecovery ? t('Recovery code') : t('Authentication code')}</label>
              <input
                id="auth-code"
                autoFocus
                required
                autoComplete="one-time-code"
                inputMode={useRecovery ? 'text' : 'numeric'}
                maxLength={useRecovery ? 32 : 6}
                pattern={useRecovery ? undefined : '[0-9]{6}'}
                value={code}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setCode(useRecovery ? e.target.value : e.target.value.replace(/\D/g, ''))}
                className={`admin-input admin-input-code ${useRecovery ? '' : 'admin-input-code-lg'}`}
                placeholder={useRecovery ? 'xxxx-xxxx' : '000000'}
              />
            </div>
            <button type="submit" disabled={loading} className="admin-btn admin-btn-primary admin-btn-block">
              {loading ? t('Checking…') : t('Verify')}
            </button>
            {second.methods.includes('totp') && second.methods.includes('recovery') && (
              <button type="button" onClick={() => { setUseRecovery(!useRecovery); setCode('') }} className="admin-text-btn admin-small">
                {useRecovery ? t('Use your authenticator app instead') : t('Lost your phone? Use a recovery code')}
              </button>
            )}
          </form>
        )}

        <p className="admin-auth-footer">
          <button type="button" onClick={() => startOver()} className="admin-text-btn">{t('Back to sign in')}</button>
        </p>
      </div>
    )
  }

  return (
    <div>
      <h1 className="admin-auth-title">{isLogin ? t('Welcome back') : t('Create your account')}</h1>
      <p className="admin-auth-lead">{isLogin ? t('Sign in to continue') : t('It only takes a minute')}</p>

      <form onSubmit={handleSubmit} className="admin-auth-form">
        {!isLogin && (
          <div>
            <label htmlFor="auth-name" className="admin-label">{t('Name')}</label>
            <input id="auth-name" className="admin-input" autoComplete="name" required value={form.name} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, name: e.target.value })} />
          </div>
        )}
        <div>
          <label htmlFor="auth-email" className="admin-label">{t('Email')}</label>
          <input id="auth-email" className="admin-input" type="email" autoComplete="email" required value={form.email} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, email: e.target.value })} />
        </div>
        <div>
          <div className="admin-row">
            <label htmlFor="auth-password" className="admin-label">{t('Password')}</label>
            {/* Offered whatever DISABLE_REGISTRATION says: a closed site still has
                people with accounts who forget their passwords. */}
            {isLogin && (
              <button type="button" onClick={() => navigate('/forgot-password')} className="admin-text-btn admin-small" style={{ marginBottom: 6 }}>{t('Forgot password?')}</button>
            )}
          </div>
          <input id="auth-password" className="admin-input" type="password" autoComplete={isLogin ? 'current-password' : 'new-password'} required minLength={8} value={form.password} onChange={(e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, password: e.target.value })} />
          {!isLogin && <p className="admin-hint">{t('At least 8 characters.')}</p>}
        </div>
        <button type="submit" disabled={loading} className="admin-btn admin-btn-primary admin-btn-block">
          {loading ? (isLogin ? t('Signing in…') : t('Creating account…')) : isLogin ? t('Sign in') : t('Create account')}
        </button>
      </form>

      {/* Only for a passkey added in Profile; one used here skips the
          password and the second step. */}
      {isLogin && passkeysSupported() && (
        <>
          <div className="admin-divider">{t('or')}</div>
          <button type="button" onClick={signInWithPasskey} disabled={loading} className="admin-btn admin-btn-block">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="admin-icon-sm" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="9" cy="7" r="4" /><path d="M2 21v-1a6 6 0 0 1 9.5-4.9" /><circle cx="17.5" cy="13.5" r="2.5" /><path d="M17.5 16v5l1.5-1.5M17.5 19l1.5-1" />
            </svg>
            {t('Sign in with a passkey')}
          </button>
        </>
      )}

      {/* With registration closed there is nothing to offer someone without an
          account, and inviting them to sign up would be a dead end. */}
      {registrationOpen && (
        <p className="admin-auth-footer">
          {isLogin ? t('Don’t have an account?') : t('Already have an account?')}{' '}
          <button type="button" onClick={() => navigate(isLogin ? '/register' : '/login')} className="admin-text-btn admin-text-btn-strong">{isLogin ? t('Sign up') : t('Sign in')}</button>
        </p>
      )}
    </div>
  )
}
