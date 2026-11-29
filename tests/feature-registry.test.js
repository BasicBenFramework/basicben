/**
 * The feature list is the folders in src/features/, and nothing else.
 *
 * src/features.ts, src/features.manifest.ts and src/client/features.ts are generated from them by
 * scripts/generate-features.js; this fails while the checked-in copies differ,
 * which is how a new folder that nobody registered, or a deleted one that is
 * still imported, shows up.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { generate, featureFolders, OUTPUTS } from '../scripts/generate-features.js'

describe('the feature registry', () => {
  test('the checked-in maps are what the folders produce', () => {
    const generated = generate()
    for (const [part, target] of Object.entries(OUTPUTS)) {
      assert.strictEqual(readFileSync(target, 'utf-8'), generated[part], `${target} is stale — run: node scripts/generate-features.js`)
    }
  })

  test('it lists every folder, and refuses one without its entry points', () => {
    assert.deepStrictEqual(featureFolders(), ['analytics', 'members', 'mysendbox', 'theme'])

    const dir = mkdtempSync(join(tmpdir(), 'features-'))
    try {
      mkdirSync(join(dir, 'half-done'))
      writeFileSync(join(dir, 'half-done', 'index.ts'), '')
      assert.throws(() => featureFolders(dir), /half-done has no manifest\.ts/)

      writeFileSync(join(dir, 'half-done', 'manifest.ts'), '')
      assert.deepStrictEqual(featureFolders(dir), ['half-done'])
      // A dashed folder still makes a valid identifier and keeps its name as the key.
      assert.match(generate(['half-done']).server, /import halfDone from '\.\/features\/half-done\/index\.ts'/)
      assert.match(generate(['half-done']).server, /\{ 'half-done': halfDone \}/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
