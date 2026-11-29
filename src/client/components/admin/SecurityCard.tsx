import { useEffect, useMemo, useState, FormEvent, ChangeEvent } from 'react'
import { api } from '../../lib/api.ts'
import { useToast } from '../../contexts/ToastContext.tsx'
import { useT } from '../../i18n/index.ts'
import { createPasskey, passkeyError, passkeysSupported } from '../../webauthn.ts'
import { qrModules, qrPath } from '../../qr.ts'

interface TwoFactorStatus {
  totp: { enabled: boolean; enabledAt: string | null }
  recoveryCodesRemaining: number
}

interface Passkey {
  id: number
  label: string
  createdAt: string
  lastUsedAt: string | null
}

/** An action that needs the current password before the server will do it. */
type Pending =
  | { kind: 'setup' }
  | { kind: 'disable' }
  | { kind: 'rotate' }
  | { kind: 'add-passkey' }
  | { kind: 'remove-passkey'; id: number; label: string }

/** The otpauth URI as a QR code, dark on white whatever the theme: scanners expect it. */
function OtpQr({ uri, label }: { uri: string; label: string }) {
  const modules = useMemo(() => qrModules(uri), [uri])
  const size = modules.length + 8
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="admin-qr">
      <path d={qrPath(modules)} fill="#000" />
    </svg>
  )
}

/**
 * Two-step verification for the signed-in account: an authenticator app (with
 * recovery codes) and passkeys. Either one makes a password sign-in ask for it
 * next; a passkey can also sign in on its own, from the sign-in page. Every change asks for the current password again, which the
 * server requires.
 */
export function SecurityCard() {
  const { t } = useT()
  const toast = useToast()

  const [status, setStatus] = useState<TwoFactorStatus | null>(null)
  const [passkeys, setPasskeys] = useState<Passkey[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [password, setPassword] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  // Enrolment in progress: the secret to type in, then the code that proves it.
  const [enrolment, setEnrolment] = useState<{ secret: string; uri: string } | null>(null)
  const [code, setCode] = useState('')
  // Shown once, straight after they are made.
  const [codes, setCodes] = useState<string[] | null>(null)

  const load = async () => {
    try {
      const [s, p] = await Promise.all([
        api.get<TwoFactorStatus>('/api/auth/2fa'),
        api.get<{ passkeys: Passkey[] }>('/api/auth/passkeys')
      ])
      setStatus(s)
      setPasskeys(p.passkeys)
    } catch (err) {
      toast.error((err as Error).message)
    }
  }

  useEffect(() => { load() }, [])

  const ask = (next: Pending) => {
    setPending(next)
    setPassword('')
    setLabel('')
  }

  const confirm = async (e: FormEvent) => {
    e.preventDefault()
    if (!pending) return
    setBusy(true)
    try {
      if (pending.kind === 'setup') {
        setEnrolment(await api.post<{ secret: string; uri: string }>('/api/auth/2fa/totp/setup', { password }))
        setCode('')
      } else if (pending.kind === 'disable') {
        await api.delete('/api/auth/2fa/totp', { body: JSON.stringify({ password }) })
        setCodes(null)
        toast.success(t('Authenticator app removed.'))
      } else if (pending.kind === 'rotate') {
        const res = await api.post<{ recoveryCodes: string[] }>('/api/auth/2fa/recovery/rotate', { password })
        setCodes(res.recoveryCodes)
      } else if (pending.kind === 'add-passkey') {
        const { options, challengeHandle } = await api.post<{ options: unknown; challengeHandle: string }>('/api/auth/passkeys/options', { password })
        let response
        try {
          response = await createPasskey(options)
        } catch (err) {
          throw new Error(passkeyError(err))
        }
        await api.post('/api/auth/passkeys/verify', { challengeHandle, response, label: label.trim() || t('Passkey') })
        toast.success(t('Passkey added.'))
      } else if (pending.kind === 'remove-passkey') {
        await api.delete(`/api/auth/passkeys/${pending.id}`, { body: JSON.stringify({ password }) })
        toast.success(t('Passkey removed.'))
      }
      setPending(null)
      await load()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setPassword('')
      setBusy(false)
    }
  }

  const confirmCode = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await api.post<{ recoveryCodes: string[] }>('/api/auth/2fa/totp/confirm', { code: code.trim() })
      setEnrolment(null)
      setCodes(res.recoveryCodes)
      toast.success(t('Two-step verification is on.'))
      await load()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const download = () => {
    const blob = new Blob([`${t('Recovery codes')}\n\n${codes!.join('\n')}\n`], { type: 'text/plain' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'recovery-codes.txt'
    link.click()
    URL.revokeObjectURL(link.href)
  }

  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : t('never'))

  const pendingTitle: Record<Pending['kind'], string> = {
    'setup': t('Set up an authenticator app'),
    'disable': t('Turn off the authenticator app'),
    'rotate': t('Make new recovery codes'),
    'add-passkey': t('Add a passkey'),
    'remove-passkey': t('Remove a passkey')
  }

  return (
    <div className="admin-card">
      <div className="admin-card-intro">
        <h2 className="admin-card-title">{t('Two-step verification')}</h2>
        <p className="admin-hint">
          {t('An authenticator app asks for a code after your password. A passkey can sign you in on its own.')}
        </p>
      </div>

      {/* Authenticator app */}
      <div className="admin-setting">
        <div>
          <div className="admin-setting-title">{t('Authenticator app')}</div>
          <div className="admin-setting-sub">
            {!status ? '…'
              : status.totp.enabled
                ? t('On since {date}. {count} recovery codes left.', { date: date(status.totp.enabledAt), count: status.recoveryCodesRemaining })
                : t('Off')}
          </div>
        </div>
        {status && (status.totp.enabled ? (
          <div className="admin-actions">
            <button type="button" className="admin-btn" onClick={() => ask({ kind: 'rotate' })}>{t('New codes')}</button>
            <button type="button" className="admin-btn admin-btn-danger" onClick={() => ask({ kind: 'disable' })}>{t('Turn off')}</button>
          </div>
        ) : !enrolment && (
          <button type="button" className="admin-btn admin-btn-primary" onClick={() => ask({ kind: 'setup' })}>{t('Set up')}</button>
        ))}
      </div>

      {enrolment && (
        <form onSubmit={confirmCode} className="admin-panel">
          <p>{t('Scan this with your authenticator app, then enter the code it shows.')}</p>
          <OtpQr uri={enrolment.uri} label={t('QR code for your authenticator app')} />
          <div>
            <div className="admin-setting-sub">{t('Or type this setup key')}</div>
            <code className="admin-secret">{enrolment.secret.match(/.{1,4}/g)?.join(' ')}</code>
          </div>
          {/* otpauth: is handed to whichever authenticator app is installed. */}
          <button type="button" onClick={() => { window.location.href = enrolment.uri }} className="admin-text-btn admin-small">
            {t('Open in an authenticator app on this device')}
          </button>
          <input
            autoFocus
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            pattern="[0-9]{6}"
            placeholder={'000000'}
            aria-label={t('Authentication code')}
            value={code}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setCode(e.target.value.replace(/\D/g, ''))}
            className="admin-input admin-input-code"
          />
          <div className="admin-actions">
            <button type="submit" className="admin-btn admin-btn-primary" disabled={busy}>{busy ? '…' : t('Turn on')}</button>
            <button type="button" className="admin-btn admin-btn-ghost" onClick={() => setEnrolment(null)}>{t('Cancel')}</button>
          </div>
        </form>
      )}

      {codes && (
        <div className="admin-panel">
          <p className="admin-setting-title">{t('Save your recovery codes')}</p>
          <p className="admin-setting-sub">{t('Each works once, if you lose your phone. They will not be shown again.')}</p>
          <div className="admin-codes">
            {codes.map((c) => <span key={c}>{c}</span>)}
          </div>
          <div className="admin-actions">
            <button type="button" className="admin-btn" onClick={() => navigator.clipboard?.writeText(codes.join('\n')).then(() => toast.success(t('Copied.')))}>{t('Copy')}</button>
            <button type="button" className="admin-btn" onClick={download}>{t('Download')}</button>
            <button type="button" className="admin-btn admin-btn-ghost" onClick={() => setCodes(null)}>{t('Done')}</button>
          </div>
        </div>
      )}

      {/* Passkeys */}
      <div className="admin-setting">
        <div>
          <div className="admin-setting-title">{t('Passkeys')}</div>
          <div className="admin-setting-sub">
            {passkeysSupported() ? t('Sign in with your fingerprint, face or screen lock instead of your password.') : t('This browser does not support passkeys.')}
          </div>
        </div>
        {passkeysSupported() && (
          <button type="button" className="admin-btn admin-btn-primary" onClick={() => ask({ kind: 'add-passkey' })}>{t('Add')}</button>
        )}
      </div>
      {passkeys.map((p) => (
        <div key={p.id} className="admin-setting">
          <div>
            <div>{p.label}</div>
            <div className="admin-setting-sub">{t('Added {added} · last used {used}', { added: date(p.createdAt), used: date(p.lastUsedAt) })}</div>
          </div>
          <button type="button" className="admin-btn admin-btn-ghost" onClick={() => ask({ kind: 'remove-passkey', id: p.id, label: p.label })}>{t('Remove')}</button>
        </div>
      ))}

      {pending && (
        <form onSubmit={confirm} className="admin-panel">
          <p className="admin-setting-title">
            {pendingTitle[pending.kind]}{pending.kind === 'remove-passkey' ? `: ${pending.label}` : ''}
          </p>
          {pending.kind === 'add-passkey' && (
            <input className="admin-input" placeholder={t('Name, such as “MacBook” or “Phone”')} aria-label={t('Name')} value={label} maxLength={60} onChange={(e: ChangeEvent<HTMLInputElement>) => setLabel(e.target.value)} />
          )}
          <input
            className="admin-input"
            type="password"
            autoFocus
            required
            autoComplete="current-password"
            placeholder={t('Current password')}
            aria-label={t('Current password')}
            value={password}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
          />
          <div className="admin-actions">
            <button type="submit" disabled={busy} className={`admin-btn ${pending.kind === 'disable' || pending.kind === 'remove-passkey' ? 'admin-btn-danger' : 'admin-btn-primary'}`}>
              {busy ? '…' : t('Continue')}
            </button>
            <button type="button" className="admin-btn admin-btn-ghost" onClick={() => setPending(null)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
    </div>
  )
}
