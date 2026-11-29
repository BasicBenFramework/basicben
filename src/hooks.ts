/**
 * Application hooks.
 *
 * This is where you extend the framework's behaviour. It is imported once by
 * `src/server/index.ts`, so every listener below is registered before the
 * server starts handling requests.
 *
 * Hook names: the content lifecycle is the CMS's (`CMS_HOOKS`, src/host/hooks.ts);
 * the server and request lifecycle is the framework's (`HOOKS`).
 *
 * ## Two kinds of hook
 *
 * A **filter** transforms a value and must return it. Returning nothing
 * replaces the value with undefined, which is the mistake to watch for.
 *
 * A **notification** is told something happened and its return value is
 * ignored. Throwing from one is contained: the error is logged with the
 * listener's name and the other listeners still run.
 */

import { hooks, HOOKS } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from './host/hooks.ts'
import { registerContentWebhooks } from './services/webhooks.ts'
import { startCronInterval } from './host/cron.ts'
import { refreshConfig } from './site/config.ts'

/**
 * SAMPLE: a filter, kept as the worked example of one. Trims titles before a
 * post is created.
 *
 * `post.creating` runs before the insert, so what it returns is what gets
 * stored. Return `{ cancel: true, reason }` instead to refuse the write. It
 * does real work — a new post's title is stored trimmed — so removing it
 * changes what the admin API stores.
 */
hooks.on(CMS_HOOKS.POST_CREATING, async (data: { title?: string }) => ({
  ...data,
  title: data.title?.trim()
}))

// Content changes, delivered to the webhook URLs configured in settings.
registerContentWebhooks()

/**
 * The scheduler, on a long-running server: every minute, run whatever core or
 * a feature has scheduled and is due (src/host/cron.ts). On serverless there
 * is no process to keep a timer, so a platform cron calls GET /api/cron/tick.
 */
hooks.on(HOOKS.SERVER_STARTED, async () => startCronInterval(), { name: 'cron:interval' })

/**
 * One value per query key, as the CMS has always read them.
 *
 * Core 0.9 hands a repeated key over as an array (`?tag=a&tag=b` gives
 * `['a', 'b']`). Every reader in the CMS takes a key as one string, many of
 * them through an `as string` that the compiler cannot check, and an array
 * there reaches a model, a `.trim()` or a SQL parameter it was never meant
 * for. So the last value wins, which is what core did before 0.9, and nothing
 * past this point ever sees an array. It runs first (priority 0), ahead of
 * the theme's home page and every route.
 */
hooks.on(
  HOOKS.REQUEST_BEFORE,
  async (context: { req: { query?: Record<string, unknown> } }) => {
    const query = context.req.query
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (Array.isArray(value)) query[key] = value[value.length - 1]
      }
    }
    return context
  },
  { name: 'query:single-values', priority: 0 }
)

/**
 * Configuration from settings (storage, site URL, mail keys: see
 * site/config.ts), reloaded at most every 30 seconds, before any handler
 * reads it. A failed read keeps the previous values rather than failing the
 * request.
 */
hooks.on(
  HOOKS.REQUEST_BEFORE,
  async (context: unknown) => {
    await refreshConfig()
    return context
  },
  { name: 'config:refresh', priority: 0 }
)
