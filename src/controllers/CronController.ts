import { publishDueNow } from '../services/publish-due.ts'
import { cronAuthorized } from '../host/cron.ts'
import type { Request, Response } from '../types/index.ts'

export const CronController = {
  /**
   * `GET /api/cron/publish-due`, for a platform scheduler.
   *
   * Requires `Authorization: Bearer $CRON_SECRET` — the header Vercel Cron sends
   * — so the endpoint cannot be used to make the server do work on demand. With
   * no CRON_SECRET configured it is disabled. `/api/cron/tick` runs this task
   * too, with every other one.
   */
  async publishDue(req: Request, res: Response) {
    if (!cronAuthorized(req)) return res.json({ error: 'Not found' }, 404)
    res.json({ announced: await publishDueNow() })
  }
}
