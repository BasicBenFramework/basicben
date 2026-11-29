/**
 * `@basicbenframework/cms/platform`: how a platform's entry file tells the
 * server where it runs.
 *
 * The server listens on a port unless told otherwise. A serverless entry
 * (site/api/index.js on Vercel, a Netlify function, a Lambda handler) says so
 * before it imports the server, and then hands each request to `app.handle`:
 *
 *   import { declareServerless } from '@basicbenframework/cms/platform'
 *   declareServerless('vercel')
 *   const { default: app } = await import('../dist/server/index.js')
 *
 * The declaration is explicit so the server does not guess from environment
 * variables, which named one platform and failed quietly on every other. It is
 * kept on `globalThis` under a registered symbol, so the entry's copy of this
 * module and a bundled copy agree.
 *
 * Sites whose entry predates 0.16 declare nothing; for them VERCEL is still
 * read, so an older site/api/index.js keeps working. That fallback goes in a
 * later release.
 */

/**
 * Where the admin's index.html comes from, for a host with no disk to read it
 * from (a Worker: core's `memorySource`). Set it before importing the server.
 */
export { setAppShellSource } from '../site/app-shell.ts'

const KEY = Symbol.for('basicben.cms.platform')

export interface ServerlessPlatform {
  /** A name for logs and site health: `vercel`, `netlify`, `lambda`, … */
  name: string
}

type Global = typeof globalThis & { [KEY]?: ServerlessPlatform }

/**
 * Declare that this process serves requests one invocation at a time: no
 * port to bind, and nothing outlives the request but what `waitUntil` keeps.
 * Call it before importing the server.
 */
export function declareServerless(name: string): void {
  ;(globalThis as Global)[KEY] = { name }
}

/** The declared platform, or null on a long-running server. */
export function declaredPlatform(): ServerlessPlatform | null {
  return (globalThis as Global)[KEY] ?? null
}

/** For tests. */
export function resetPlatform(): void {
  delete (globalThis as Global)[KEY]
}

/** Whether to skip `listen()` and the in-process cron interval. */
export function isServerlessProcess(): boolean {
  if (declaredPlatform()) return true
  // Entries written before 0.16 did not declare: see above.
  return Boolean(process.env.VERCEL)
}
