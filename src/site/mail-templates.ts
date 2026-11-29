/**
 * Mail templates: the site's own first, then the CMS's.
 *
 * A site overrides one template by putting a file of the same name in its
 * mail/ directory. The lookup is per file, so it can replace the HTML part
 * alone and keep the CMS's text part. Everything it does not override comes
 * from the CMS's mail/, found beside src/ in the repository and beside lib/
 * in the package.
 *
 * Core's renderMail takes the list and picks each part from the first directory
 * that has it.
 */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderMail as renderFrom } from '@basicbenframework/core/mail'

/** The CMS's templates. A URL Vercel's tracer follows into the function. */
export const CMS_MAIL = fileURLToPath(new URL('../../mail/', import.meta.url))

/** The site's overrides, relative to where the site runs. */
export const SITE_MAIL = 'mail'

/** Render a template's text and HTML parts. Throws when neither directory has it. */
export function renderMail(name: string, data: Record<string, unknown> = {}): { text?: string; html?: string } {
  // Running from the repository itself, the site's mail/ is the CMS's.
  const dirs = resolve(process.cwd(), SITE_MAIL) === resolve(CMS_MAIL) ? [CMS_MAIL] : [SITE_MAIL, CMS_MAIL]
  return renderFrom(name, data, dirs)
}
