/**
 * The CMS's mail templates travel as a module, generated from mail/.
 *
 * scripts/generate-mail.js writes src/site/cms-mail.ts; this fails while the
 * checked-in module differs from what it would write, so an edit to mail/
 * that was not regenerated cannot ship.
 */
import { test } from 'node:test'
import assert from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('src/site/cms-mail.ts is what scripts/generate-mail.js produces', async () => {
  const { render, OUTPUT } = await import(pathToFileURL(join(ROOT, 'scripts/generate-mail.js')).href)
  assert.strictEqual(readFileSync(OUTPUT, 'utf8'), render(), 'run npm run generate:mail')
})

test('every template in mail/ renders without the directory', async () => {
  const { CMS_MAIL_FILES } = await import(pathToFileURL(join(ROOT, 'src/site/cms-mail.ts')).href)
  assert.deepStrictEqual(Object.keys(CMS_MAIL_FILES).sort(), readdirSync(join(ROOT, 'mail')).filter((n) => /\.(txt|html)$/.test(n)).sort())
  assert.doesNotMatch(readFileSync(join(ROOT, 'src/site/mail-templates.ts'), 'utf8'), /node:fs|import\.meta\.url/)
})
