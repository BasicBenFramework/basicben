/**
 * Run a job without the request waiting for it, and never let it throw.
 *
 * Core's runner (core 0.12): a failure is logged as `[label] failed: …`
 * rather than becoming an unhandled rejection, and on a platform that supplies
 * `waitUntil` the job is handed to it, so the instance is kept alive until the
 * job settles instead of being frozen once the response is sent. The Vercel
 * entry (site/api/index.js) supplies Vercel's per request.
 *
 * Every caller is still work that is retried or resumed later (a queue, a
 * dirty flag), or a notification that is best-effort by design: a host with
 * no `waitUntil` may still cut a job short.
 */
export { inBackground, settleBackground } from '@basicbenframework/core/server'
