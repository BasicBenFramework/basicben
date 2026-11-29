/**
 * Newsletters: what runs the queue. A cron endpoint for a platform
 * scheduler, and a throttled kick from routes with traffic. The queue itself
 * is newsletter.ts.
 */

import { processNewsletterQueue } from './newsletter.ts'
import { pruneMagicLinks } from './session.ts'
import { cronAuthorized, inBackground } from '../../host/sdk.ts'
import type { Request, Response } from '../../host/sdk.ts'

let lastRun = 0

/** Kick a small batch at most once a minute, without delaying the request. */
export function kickNewsletterQueue(limit = 10): void {
  if (Date.now() - lastRun < 60_000) return
  lastRun = Date.now()
  // Frozen mid-batch on a serverless host costs nothing: the queue resumes.
  inBackground('newsletter', () => processNewsletterQueue(limit))
}

/** Middleware form of `kickNewsletterQueue`, for routes with traffic. */
export function newslettersOpportunistically(_req: Request, _res: Response, next: () => void) {
  kickNewsletterQueue()
  next()
}

/**
 * `GET /api/cron/newsletters`, for a platform scheduler.
 *
 * The same rule as `/api/cron/publish-due`: `Authorization: Bearer
 * $CRON_SECRET`, and with no secret configured the endpoint does not exist.
 * `?limit=` sizes the batch (default 100, at most 500) so a host with a short
 * function timeout can ask for less.
 */
export async function newslettersCronEndpoint(req: Request, res: Response) {
  if (!cronAuthorized(req)) return res.json({ error: 'Not found' }, 404)

  lastRun = Date.now()
  const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 100))
  const outcome = await processNewsletterQueue(limit)
  // Housekeeping that needs a tick and has no other: spent magic links.
  await pruneMagicLinks().catch(() => {})
  res.json(outcome)
}
