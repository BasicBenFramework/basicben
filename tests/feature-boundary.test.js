/**
 * A feature uses the CMS through src/host/sdk.ts, and nothing deeper.
 *
 * Features used to reach into about 25 internal modules — models, middleware,
 * helpers — so moving any of them meant editing features, and nobody could
 * say what a feature depended on. Now a feature's server code imports from its
 * own folder, from the framework (`@basicbenframework/core/*`), from Node, and
 * from the SDK. This fails on anything else.
 *
 * The admin side (`*.tsx`) is checked by the same rule only where it already
 * complies; see ADMIN_PENDING.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FEATURES = join(ROOT, 'src/features')
const SDK = join(ROOT, 'src/host/sdk.ts')

/**
 * Admin components that still import the client's internals (layouts,
 * components, the api helper) rather than a client SDK. They move with the
 * client; until then they are listed, not checked.
 */
const ADMIN_PENDING = new Set([
  'analytics/AnalyticsPage.tsx',
  'analytics/admin.tsx',
  'members/MembersPage.tsx',
  'members/PostAccessBox.tsx',
  'members/admin.tsx',
  'mysendbox/MySendboxSettingsCard.tsx',
  'mysendbox/admin.tsx',
  'theme/ThemeSettingsCard.tsx',
  'theme/admin.tsx'
])

function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, found)
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(path)
  }
  return found
}

/** Every module specifier a file names: static imports, re-exports, side-effect and dynamic imports. */
function specifiers(source) {
  const found = []
  const patterns = [
    /^\s*(?:import|export)\s[^'"]*?\sfrom\s*['"]([^'"]+)['"]/gm,
    /^\s*import\s*['"]([^'"]+)['"]/gm,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  ]
  for (const pattern of patterns) for (const match of source.matchAll(pattern)) found.push(match[1])
  return found
}

function violations(file) {
  const feature = relative(FEATURES, file).split(sep)[0]
  const own = join(FEATURES, feature) + sep

  return specifiers(readFileSync(file, 'utf-8')).filter((spec) => {
    if (spec.startsWith('node:') || spec.startsWith('@basicbenframework/core')) return false
    if (!spec.startsWith('.')) return true
    const target = resolve(dirname(file), spec)
    return !(target.startsWith(own) || target === SDK)
  })
}

describe('the feature boundary', () => {
  const files = walk(FEATURES)

  test('the scan found the features', () => {
    assert.ok(files.length > 40, `only found ${files.length} files`)
    for (const name of ['analytics', 'members', 'mysendbox', 'theme']) {
      assert.ok(files.some((file) => file.startsWith(join(FEATURES, name) + sep)), name)
    }
  })

  test('server code imports only its own folder, core, Node and the SDK', () => {
    const offenders = files
      .filter((file) => !ADMIN_PENDING.has(relative(FEATURES, file)))
      .flatMap((file) => violations(file).map((spec) => `${relative(ROOT, file)} imports ${spec}`))

    assert.deepStrictEqual(offenders, [])
  })

  test('the pending list only names files that still need it', () => {
    // An admin file that complies should come off the list, so the rule
    // starts covering it.
    for (const name of ADMIN_PENDING) {
      const file = join(FEATURES, name)
      assert.ok(violations(file).length > 0, `${name} complies now: remove it from ADMIN_PENDING`)
    }
  })

  test("core's Post does not name a feature's column", () => {
    // send_newsletter is the members feature's: it registers the column
    // (host.content.postColumns) and its filter supplies the value.
    const post = readFileSync(join(ROOT, 'src/models/Post.ts'), 'utf-8')
    assert.doesNotMatch(post, /send_newsletter/)
    assert.match(readFileSync(join(FEATURES, 'members/index.ts'), 'utf-8'), /host\.content\.postColumns\(\['send_newsletter'\]\)/)
  })

  test('the checker catches what it should', () => {
    // A rule that never fails proves nothing. The same resolution, on
    // specifiers a feature must not use.
    const fake = join(FEATURES, 'theme/fake.ts')
    const own = join(FEATURES, 'theme') + sep
    const reaches = (spec) => {
      const target = resolve(dirname(fake), spec)
      return !(target.startsWith(own) || target === SDK)
    }
    assert.ok(reaches('../../models/Post.ts'))
    assert.ok(reaches('../../host/index.ts'))
    assert.ok(reaches('../members/events.ts'))
    assert.ok(!reaches('../../host/sdk.ts'))
    assert.ok(!reaches('./templates.ts'))
    assert.deepStrictEqual(specifiers("import { a } from '../../x.ts'\nexport * from './y.ts'\nimport './z.ts'\nawait import('../w.ts')"), ['../../x.ts', './y.ts', './z.ts', '../w.ts'])
  })
})
