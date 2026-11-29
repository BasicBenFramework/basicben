/**
 * Content changes, delivered to whatever is configured at /admin/webhooks.
 *
 * This is what stops a headless consumer polling. Delivery is at-most-once —
 * see `@basicbenframework/core/webhooks` for why there is no retry queue — so a
 * consumer that cannot miss an event should poll as a backstop.
 *
 * Every one of these is a *notification*: it is told what happened after the
 * fact, and a failure here cannot fail the write that triggered it.
 */

import { hooks } from '@basicbenframework/core/hooks'
import { deliver } from '@basicbenframework/core/webhooks'
import { CMS_HOOKS } from '../host/hooks.ts'
import { Settings } from '../models/Settings.ts'

const CONTENT_EVENTS = [
  [CMS_HOOKS.POST_CREATED, 'post'],
  [CMS_HOOKS.POST_UPDATED, 'post'],
  [CMS_HOOKS.POST_DELETED, 'post'],
  [CMS_HOOKS.PAGE_CREATED, 'page'],
  [CMS_HOOKS.PAGE_UPDATED, 'page'],
  [CMS_HOOKS.PAGE_DELETED, 'page'],
  [CMS_HOOKS.MEDIA_UPLOADED, 'media'],
  [CMS_HOOKS.MEDIA_DELETED, 'media']
] as const

/**
 * The key webhook signatures are made with.
 *
 * Its own secret, never APP_KEY. Every receiver has to hold the signing key to
 * verify a delivery, and APP_KEY also signs sessions — handing it to a build
 * server or a third-party integration handed them the means to mint an admin
 * login. With no WEBHOOK_SECRET set, deliveries are skipped rather than sent
 * unsigned or signed with something the receiver cannot know.
 */
let warnedNoSecret = false
function webhookSecret(): string | null {
  const secret = process.env.WEBHOOK_SECRET
  if (secret) return secret
  if (!warnedNoSecret) {
    warnedNoSecret = true
    console.warn('[webhooks] WEBHOOK_SECRET is not set; webhook deliveries are skipped.')
  }
  return null
}

/** Register one delivering listener per content event. Called once, from src/hooks.ts. */
export function registerContentWebhooks(): void {
  for (const [event, kind] of CONTENT_EVENTS) {
    hooks.on(
      event,
      async (payload: Record<string, any>) => {
        const urls = await Settings.getWebhookUrls()

        if (urls.length === 0) return

        const secret = webhookSecret()
        if (!secret) return

        // The record is under its own key — `{ post }`, `{ page }` — except for
        // media, which reports the row directly.
        const record = payload?.[kind] ?? payload

        await deliver({
          urls,
          event,
          data: { id: record?.id ?? null, slug: record?.slug ?? null },
          secret,
          // Production refuses loopback and private addresses, so a webhook
          // URL cannot be pointed at the metadata service or an internal host.
          // A local receiver during development is the normal case, and
          // WEBHOOK_ALLOW_PRIVATE opts a production install in when its receiver
          // really is on the private network (a build service beside it).
          allowPrivate: process.env.NODE_ENV !== 'production' || process.env.WEBHOOK_ALLOW_PRIVATE === 'true'
        })
      },
      { name: `webhook:${event}` }
    )
  }
}
