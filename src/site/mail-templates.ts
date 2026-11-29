/**
 * Mail templates: the site's own first, then the CMS's.
 *
 * A site overrides one template by putting a file of the same name in its
 * mail/ directory. The lookup is per file, so it can replace the HTML part
 * alone and keep the CMS's text part. Everything it does not override comes
 * from the CMS's own templates.
 *
 * The CMS's are bundled into a module (cms-mail.ts, generated from mail/ by
 * scripts/generate-mail.js), so they need no disk beside the package: not on
 * Vercel, where they used to need an `includeFiles` entry, and not on a host
 * with no filesystem at all. Only the site's overrides are read from disk,
 * and a site without a mail/ directory simply has none.
 *
 * Core's renderMail takes the list and picks each part from the first source
 * that has it.
 */
import { renderMail as renderFrom, mailTemplates } from '@basicbenframework/core/mail'
import { CMS_MAIL_FILES } from './cms-mail.ts'

/** The CMS's templates, from the bundled module. */
export const CMS_MAIL: ReturnType<typeof mailTemplates> = mailTemplates(CMS_MAIL_FILES)

/** The site's overrides, relative to where the site runs. */
export const SITE_MAIL = 'mail'

/** Render a template's text and HTML parts. Throws when no source has it. */
export function renderMail(name: string, data: Record<string, unknown> = {}): { text?: string; html?: string } {
  return renderFrom(name, data, [SITE_MAIL, CMS_MAIL])
}
