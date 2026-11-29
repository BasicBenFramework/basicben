/**
 * Newsletters: building the mail for one recipient. The queue that sends it is
 * newsletter.ts.
 */

import { getMailer, extractAddress } from '@basicbenframework/core/mail'
import { sanitizeHtml, stripTags, escapeHtml } from '@basicbenframework/core/content'
import { absoluteUrl } from '@basicbenframework/core/storage'
import { issueMemberUnsubscribeToken } from './session.ts'
import { renderMail, Settings, siteUrl, appUrl } from '../../host/sdk.ts'

export interface PostForMail {
  id: number
  title: string
  slug: string | null
  excerpt: string | null
  content_html: string | null
}

/**
 * Make every link and image in a post's HTML absolute.
 *
 * A mail client has no page to resolve `/uploads/x.png` or `/blog/other`
 * against. Images resolve against APP_URL — where local storage serves them —
 * and links against the public site, the same split the content API uses.
 * Only root-relative values are touched; `//host` and absolute URLs are left
 * alone, and anything else the sanitizer already refused.
 */
export function absolutize(html: string, site = siteUrl(), app = appUrl()): string {
  return html.replace(/(\s(href|src)=")(\/(?!\/)[^"]*)"/gi, (_match, prefix: string, attr: string, path: string) => {
    const base = attr.toLowerCase() === 'src' ? app : site
    return `${prefix}${base ? absoluteUrl(path, base) : path}"`
  })
}

/** The public URL of a post, as the feeds build it. */
export function postUrl(post: { id: number; slug: string | null }): string {
  return `${siteUrl()}/blog/${post.slug || post.id}`
}

/** A display name that cannot break out of a From header. */
function cleanName(value: string): string {
  return value.replace(/[\r\n"<>\\]/g, '').trim().slice(0, 100)
}

/**
 * The message for one recipient.
 *
 * The body is sanitized again here even though `content_html` is already a
 * sanitized render: it is about to be delivered outside the site, to mail
 * clients with their own idea of what is safe, and a listener on
 * `content.save` may have put something in the column the sanitizer would
 * not. Sanitizing twice costs microseconds; trusting a cache is how a stored
 * value becomes a mail-borne one.
 */
export async function buildNewsletterMessage(
  post: PostForMail,
  recipient: { email: string; memberId: number | null },
  { unsubscribe = true }: { unsubscribe?: boolean } = {}
): Promise<Record<string, unknown>> {
  const [siteName, senderName, replyTo, footer] = await Promise.all([
    Settings.getSiteName(),
    Settings.get('newsletter_sender_name'),
    Settings.get('newsletter_reply_to'),
    Settings.get('newsletter_footer')
  ])

  const contentHtml = absolutize(sanitizeHtml(post.content_html ?? ''))

  // A test send goes to someone who is not a member; their link names nobody
  // and the unsubscribe page says so rather than unsubscribing a stranger.
  const unsubscribeUrl = `${appUrl()}/api/v1/members/unsubscribe?token=${encodeURIComponent(
    issueMemberUnsubscribeToken(recipient.memberId ?? 0)
  )}`

  const { from } = await getMailer()
  const name = cleanName(senderName || siteName)
  const address = from ? extractAddress(from) : ''

  // Without the site's own link when a provider sends it: the provider adds
  // its unsubscribe footer and header, and a second link that only the CMS
  // understands would unsubscribe someone from the wrong list.
  const escaped = escapeHtml(unsubscribeUrl)
  const unsubscribeHtml = unsubscribe
    ? `<p style="margin: 0; font-size: 13px; color: #666; line-height: 1.5;">You are receiving this because you subscribed to ${escapeHtml(siteName)}. <a href="${escaped}" style="color: #666;">Unsubscribe</a> — no account needed.</p>`
    : ''
  const unsubscribeText = unsubscribe
    ? `You are receiving this because you subscribed to ${siteName}.\nUnsubscribe, no account needed:\n${unsubscribeUrl}`
    : ''

  return {
    to: recipient.email,
    ...(address && name ? { from: `"${name}" <${address}>` } : {}),
    ...(replyTo ? { replyTo } : {}),
    subject: post.title,
    // RFC 8058 one-click: the mail client's own unsubscribe button POSTs to
    // the same link, so a reader never has to find it in the body — and
    // Gmail and Yahoo require it of bulk senders.
    headers: unsubscribe
      ? {
          'List-Unsubscribe': `<${unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          Precedence: 'bulk'
        }
      : { Precedence: 'bulk' },
    ...renderMail('newsletter', {
      title: post.title,
      siteName,
      postUrl: postUrl(post),
      contentHtml,
      contentText: stripTags(contentHtml),
      footer: footer || '',
      unsubscribeHtml,
      unsubscribeText
    })
  }
}
