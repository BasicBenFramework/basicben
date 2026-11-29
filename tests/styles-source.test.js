/**
 * The admin is styled by its own plain stylesheets, and they ship.
 *
 * It used to be Tailwind, compiled by each site from lib/client/styles.css. A
 * site compiles that from inside node_modules, which Tailwind skips when it
 * scans for class names, so without an explicit @source the admin shipped
 * unstyled (cms.ctmakes.com, CMS 0.7.1). The admin's own classes were a 1,000
 * line string injected with <style>. Now there is one plain stylesheet per
 * concern, bundled by Vite from the import in main.tsx, and nothing to scan.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(ROOT, path), 'utf-8')

test('the admin entry imports its stylesheets', () => {
  const main = read('src/main.tsx')
  assert.match(main, /^import '\.\/client\/admin\.css'$/m)
  assert.match(main, /^import '\.\/client\/styles\.css'$/m)
})

test('no stylesheet needs Tailwind', () => {
  for (const file of ['src/client/admin.css', 'src/client/styles.css']) {
    const css = read(file)
    assert.doesNotMatch(css, /@import ['"]tailwindcss['"]|@source|@theme|@apply/, `${file} uses Tailwind`)
  }
  const pkg = JSON.parse(read('package.json'))
  for (const name of ['tailwindcss', '@tailwindcss/vite']) {
    assert.ok(!(name in (pkg.dependencies ?? {})), `${name} is still a dependency`)
  }
  assert.doesNotMatch(read('src/vite.ts'), /tailwind/i)
})

test('build:lib copies every stylesheet, not one named file', () => {
  // `cp src/client/styles.css` was enough while there was one. A second file
  // missing from lib/ is an import that fails in every site's build.
  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.scripts['build:lib'], /node scripts\/copy-css\.mjs/)
  assert.match(read('scripts/dev.mjs'), /copyCss/)
})

test('the admin no longer injects its stylesheet from a string', () => {
  assert.doesNotMatch(read('src/client/layouts/AdminLayout.tsx'), /<style>|adminStyles/)
})
