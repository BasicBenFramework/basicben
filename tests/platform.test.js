/**
 * A platform's entry says where the server runs; the server does not guess.
 *
 * - declareServerless() before importing the server: no listen(), no
 *   in-process cron interval.
 * - site/api/index.js, driven as Vercel calls it: it declares Vercel, serves
 *   through app.handle, and hands background work to Vercel's waitUntil.
 * - An entry written before 0.16 declares nothing, and VERCEL still counts.
 */

import { test, after } from 'node:test'
import assert from 'node:assert'
import { mkdirSync, copyFileSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const load = (path) => import(pathToFileURL(join(ROOT, path)).href)

// Inside site/, so the entry's package imports resolve as they do in a site.
const scratch = join(ROOT, 'site', `.platform-test-${randomBytes(4).toString('hex')}`)
after(() => rmSync(scratch, { recursive: true, force: true }))

test('a declaration, not an environment variable, makes the process serverless', async () => {
  const platform = await load('src/server/platform.ts')
  const vercel = process.env.VERCEL
  delete process.env.VERCEL
  try {
    platform.resetPlatform()
    assert.strictEqual(platform.isServerlessProcess(), false)

    platform.declareServerless('netlify')
    assert.deepStrictEqual(platform.declaredPlatform(), { name: 'netlify' })
    assert.strictEqual(platform.isServerlessProcess(), true)

    platform.resetPlatform()
    process.env.VERCEL = '1'
    assert.strictEqual(platform.isServerlessProcess(), true, 'an entry from before 0.16 still works on Vercel')
  } finally {
    platform.resetPlatform()
    if (vercel === undefined) delete process.env.VERCEL
    else process.env.VERCEL = vercel
  }
})

test('the server and the cron interval ask the declaration', () => {
  for (const file of ['src/server/index.ts', 'src/host/cron.ts']) {
    const source = readFileSync(join(ROOT, file), 'utf8')
    assert.match(source, /isServerlessProcess\(\)/, file)
    assert.doesNotMatch(source, /process\.env\.VERCEL/, file)
  }
})

test('the Vercel entry serves through app.handle and hands background work to waitUntil', async () => {
  mkdirSync(join(scratch, 'api'), { recursive: true })
  mkdirSync(join(scratch, 'dist/server'), { recursive: true })
  copyFileSync(join(ROOT, 'site/api/index.js'), join(scratch, 'api/index.js'))
  writeFileSync(join(scratch, 'package.json'), '{"type":"module"}')
  // Stands in for the built server: what it saw, and one background job.
  writeFileSync(join(scratch, 'dist/server/index.js'), `
    import { inBackground } from '@basicbenframework/core/server'
    import { declaredPlatform } from '@basicbenframework/cms/platform'
    export const seenAtImport = declaredPlatform()
    export default {
      get server() { throw new Error('no http.Server on Vercel') },
      async handle(req, res) {
        inBackground('test', async () => {})
        res.handled = req.url
      }
    }
  `)

  const handed = []
  const symbol = Symbol.for('@vercel/request-context')
  globalThis[symbol] = { get: () => ({ waitUntil: (promise) => handed.push(promise) }) }
  try {
    const entry = await import(pathToFileURL(join(scratch, 'api/index.js')).href)
    const built = await import(pathToFileURL(join(scratch, 'dist/server/index.js')).href)
    assert.deepStrictEqual(built.seenAtImport, { name: 'vercel' }, 'declared before the server was imported')

    const res = {}
    await entry.default({ url: '/api/site' }, res)
    assert.strictEqual(res.handled, '/api/site')
    assert.strictEqual(handed.length, 1, 'the background job went to waitUntil')
    await handed[0]
  } finally {
    delete globalThis[symbol]
    ;(await load('src/server/platform.ts')).resetPlatform()
  }
})
