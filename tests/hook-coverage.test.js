/**
 * Every declared hook must have a call site.
 *
 * A hook constant with nothing firing it is the worst kind of bug this project
 * has: someone reads `HOOKS.SERVER_STARTED`, writes a listener, and
 * nothing happens — no error, no warning, just silence. That exact hook was
 * declared and unfired for several versions, because `server.started` was only
 * raised from `app.start()` and nothing calls `app.start()`.
 *
 * The docs claim this check exists ("Every hook the framework declares fires —
 * that is checked by a test that walks the constants and looks for a call
 * site"). It did not, until this file. Every one passed on the day it was written;
 * the value is in the next hook someone adds.
 *
 * It reads the template's sources as well as the framework's, because the two
 * share `HOOKS` and the split is not the listener's problem: content and
 * CRUD hooks fire from the generated app's controllers, lifecycle and transport
 * hooks from the framework. A hook fired from either is a hook that fires.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOOKS } from '@basicbenframework/core/hooks'
import { CMS_HOOKS } from '../src/host/hooks.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Both sides, still. Most hooks are declared and fired inside the framework
// (server.starting, request.before, mail.sending); the CMS fires the content
// ones. Scanning only this repository would report the framework's own hooks
// as dead, which is a false alarm rather than a finding. The published package
// ships its source, so the installed copy is scannable — this survives core
// living in another repository.
const SOURCE_ROOTS = ['src', 'node_modules/@basicbenframework/core/src']

/** Every hook name, paired with the constant path that names it. */
function declaredHooks(obj = HOOKS, path = []) {
  const found = []

  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string') found.push({ name: value, constant: [...path, key].join('.') })
    else found.push(...declaredHooks(value, [...path, key]))
  }

  return found
}

/**
 * The file the hooks are declared in.
 *
 * It has to be excluded or the test passes vacuously: the declaration contains
 * every hook name as a string literal, so scanning it finds a "call site" for
 * every hook including one nothing fires. The first version of this test did
 * exactly that and reported all-green for a hook invented to break it.
 */
const DECLARATION = join(ROOT, 'node_modules/@basicbenframework/core/src/hooks/index.js')

/** The CMS's own declaration of its names, excluded for the same reason. */
const CMS_DECLARATION = join(ROOT, 'src/host/hooks.ts')

/** Application sources, excluding tests — a test firing a hook is not a call site. */
function sourceFiles(dir, found = []) {
  if (!existsSync(dir)) return found

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git'].includes(entry.name)) continue

    const path = join(dir, entry.name)

    if (entry.isDirectory()) sourceFiles(path, found)
    else if (
      /\.(js|ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\./.test(entry.name) &&
      path !== DECLARATION &&
      path !== CMS_DECLARATION
    ) {
      found.push(path)
    }
  }

  return found
}

describe('hook coverage', () => {
  const hooks = declaredHooks()
  const sources = SOURCE_ROOTS.flatMap((root) => sourceFiles(join(ROOT, root)))
  const blob = sources.map((file) => readFileSync(file, 'utf-8')).join('\n')

  test('the source roots were actually found', () => {
    // Guard against the whole test passing vacuously if the layout moves: an
    // empty blob would make every "has a call site" assertion fail loudly, but
    // a *partial* one would not, so assert the scan is plausible.
    assert.ok(sources.length > 50, `only scanned ${sources.length} files`)
    assert.ok(hooks.length > 0, 'no hooks declared')
  })

  for (const { name, constant } of hooks) {
    test(`${name} has a call site`, () => {
      const fired =
        blob.includes(`HOOKS.${constant}`) ||
        blob.includes(`'${name}'`) ||
        blob.includes(`"${name}"`)

      assert.ok(
        fired,
        `${name} is declared as HOOKS.${constant} but nothing fires it. ` +
          `A listener for it would never run, silently.`
      )
    })
  }
})

describe('the CMS\'s hook names', () => {
  const sources = sourceFiles(join(ROOT, 'src'))
  const blob = sources.map((file) => readFileSync(file, 'utf-8')).join('\n')

  test('are the strings core declares, so listeners on either constant are the same listener', () => {
    for (const [key, name] of Object.entries(CMS_HOOKS)) {
      if (key in HOOKS) assert.strictEqual(name, HOOKS[key], `CMS_HOOKS.${key} differs from core's HOOKS.${key}`)
    }
  })

  test('every content-lifecycle name core declares is in CMS_HOOKS', () => {
    const lifecycle = Object.keys(HOOKS).filter((key) => /^(POST|PAGE|COMMENT|AUTH|ADMIN|EMAIL)_|^CONTENT_(SAVE|DELETE)$/.test(key))
    for (const key of lifecycle) assert.ok(key in CMS_HOOKS, `${key} is missing from CMS_HOOKS`)
  })

  for (const [key, name] of Object.entries(CMS_HOOKS)) {
    test(`${name} has a call site in the CMS`, () => {
      assert.ok(
        blob.includes(`CMS_HOOKS.${key}`) || blob.includes(`MEDIA_HOOKS.${key.replace(/^MEDIA_/, '')}`),
        `CMS_HOOKS.${key} is declared but nothing in src/ uses it`
      )
    })
  }

  test('the CMS fires its own names through CMS_HOOKS, never core\'s copies', () => {
    const cms = Object.keys(CMS_HOOKS).join('|')
    const offenders = sources.filter((file) => !file.includes('/src/client/') && !file.endsWith('.tsx') && new RegExp(`(?<![\\w.])HOOKS\\.(${cms})\\b`).test(readFileSync(file, 'utf-8')))
    assert.deepStrictEqual(offenders.map((file) => file.slice(ROOT.length + 1)), [])
  })
})
