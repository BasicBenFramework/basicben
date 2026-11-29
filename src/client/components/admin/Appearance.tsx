import { useEffect, useState } from 'react'
import { useT } from '../../i18n/index.ts'

/**
 * Light, dark, or whatever the system says: the one appearance setting, for
 * the admin and the sign-in pages alike.
 *
 * Kept in this browser. 'system' stores nothing and sets no attribute, which is
 * what lets the stylesheet's media query decide (see the tokens at the top of
 * admin.css); 'light' and 'dark' set `data-theme` on the layout's root, which
 * wins in both directions.
 */
export type Appearance = 'system' | 'light' | 'dark'

const THEME_KEY = 'admin-theme'

function storedAppearance(): Appearance {
  try {
    const value = localStorage.getItem(THEME_KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

/** The chosen appearance, its setter, and the `data-theme` value for the root. */
export function useAppearance(): [Appearance, (next: Appearance) => void, 'light' | 'dark' | undefined] {
  const [appearance, setAppearance] = useState<Appearance>(storedAppearance)

  useEffect(() => {
    try {
      if (appearance === 'system') localStorage.removeItem(THEME_KEY)
      else localStorage.setItem(THEME_KEY, appearance)
    } catch {
      // Private mode or blocked storage: the choice lasts as long as the page.
    }
  }, [appearance])

  return [appearance, setAppearance, appearance === 'system' ? undefined : appearance]
}

/** The three-way switch in the admin header and above the sign-in card. */
export function AppearanceSwitch({ value, onChange }: { value: Appearance; onChange: (next: Appearance) => void }) {
  const { t } = useT()

  return (
    <div className="admin-appearance" role="group" aria-label={t('Appearance')}>
      {(['system', 'light', 'dark'] as Appearance[]).map(option => (
        <button
          key={option}
          type="button"
          className={`admin-appearance-option ${value === option ? 'active' : ''}`}
          onClick={() => onChange(option)}
          title={option === 'system' ? t('System theme') : option === 'light' ? t('Light theme') : t('Dark theme')}
          aria-pressed={value === option}
        >
          {option === 'system' ? '◐' : option === 'light' ? '☀' : '☾'}
        </button>
      ))}
    </div>
  )
}
