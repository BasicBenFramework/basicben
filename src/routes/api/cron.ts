import { CronController } from '../../controllers/CronController.ts'
import { cronTickEndpoint } from '../../host/cron.ts'
import type { Router } from '../../host/index.ts'

/** Endpoints for a platform scheduler. Each checks CRON_SECRET itself. */
export default (router: Router) => {
  // Everything scheduled, core's and every feature's: the one route a
  // platform cron needs. See src/host/cron.ts.
  router.get('/api/cron/tick', cronTickEndpoint)
  router.get('/api/cron/publish-due', CronController.publishDue)
}
