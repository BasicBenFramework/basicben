/**
 * The Vercel entry point.
 *
 * Vercel invokes a handler per request and gives the function no port to
 * bind, so this file declares as much before the server is imported — the
 * server then skips `listen()` and its in-process cron interval — and hands
 * each request to `app.handle`, the same middleware chain, router and error
 * handler that a listening server runs. Vercel passes Node's own
 * IncomingMessage and ServerResponse, which is what `handle` takes.
 *
 * Background work (a comment notification, a newsletter batch, a contact
 * sync) is handed to Vercel's `waitUntil`, so the function stays alive until
 * it settles instead of being frozen once the response is sent. Vercel puts
 * the per-request context, `waitUntil` included, on a registered symbol;
 * `@vercel/functions` reads the same one. Without it the work simply runs.
 *
 * The server import is the *built* one, after the declaration, hence dynamic.
 * Vite has already resolved every route, controller and model into one module,
 * so the function bundle does not have to reproduce the project's build.
 * `dist/` is produced by `buildCommand` before functions are bundled.
 */

import { declareServerless } from '@basicbenframework/cms/platform'
import { runWithWaitUntil } from '@basicbenframework/core/server'

declareServerless('vercel')

const { default: app } = await import('../dist/server/index.js')

const VERCEL_CONTEXT = Symbol.for('@vercel/request-context')

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export default function handler(req, res) {
  const waitUntil = globalThis[VERCEL_CONTEXT]?.get?.()?.waitUntil
  // handle() never rejects, and owns the response from here, errors included.
  return runWithWaitUntil(waitUntil, () => app.handle(req, res))
}
