/**
 * Headless is a setting: Settings → Public site, read at run time.
 *
 * The theme registers itself as the site's public renderer, and the core asks
 * it whether this host has pages: robots.txt, GET /api/site (what the admin's
 * "View site" opens) and the theme's own routes. DISABLE_PUBLIC_SITE locks it
 * off whatever the setting says.
 *
 * Real modules over a scratch database, as core-adoption.test.js does.
 */

import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const load = (path) => import(pathToFileURL(join(ROOT, path)).href)

const scratch = mkdtempSync(join(tmpdir(), 'basicben-public-site-'))
process.env.DATABASE_URL = join(scratch, 'test.sqlite')
process.env.APP_KEY = 'public-site-test-key-that-is-long-enough-to-sign-with'
process.env.APP_URL = 'https://cms.example'
delete process.env.PUBLIC_THEME
delete process.env.DISABLE_PUBLIC_SITE
delete process.env.SITE_URL

let db, site, config, settings, feeds

function response() {
  return {
    status: 200,
    headers: {},
    json(data, status = 200) { this.body = data; this.status = status },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    end(body) { this.body = body }
  }
}

async function setSetting(key, value) {
  await db.run('DELETE FROM settings WHERE key = ?', [key])
  if (value !== null) await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, value])
  await config.refreshConfig({ force: true })
}

async function siteInfo() {
  const res = response()
  await settings.SettingsController.getSiteInfo({ params: {}, query: {}, headers: {} }, res)
  return res.body.public_site
}

async function robots() {
  const res = response()
  await feeds.FeedController.robots({ params: {}, query: {}, headers: {} }, res)
  return res.body
}

before(async () => {
  const { createMigrator } = await load('node_modules/@basicbenframework/core/src/db/migrator.js')
  await (await createMigrator()).migrate()
  db = await (await import('@basicbenframework/core/db')).getDb()

  site = await load('src/site/public-site.ts')
  config = await load('src/site/config.ts')
  settings = await load('src/controllers/SettingsController.ts')
  feeds = await load('src/controllers/FeedController.ts')

  // What the server does at boot for a site listing the theme.
  const { registerFeatures } = await load('src/host/index.ts')
  await registerFeatures([(await load('src/features/theme/index.ts')).default])
})

after(() => rmSync(scratch, { recursive: true, force: true }))

beforeEach(async () => {
  delete process.env.PUBLIC_THEME
  delete process.env.DISABLE_PUBLIC_SITE
  await setSetting('public_theme', null)
  await setSetting('site_url', null)
})

describe('the setting decides', () => {
  test('a new site is headless, with nowhere for "View site" to go', async () => {
    assert.strictEqual(await site.publicSiteMode(), 'headless')
    assert.deepStrictEqual(await siteInfo(), { mode: 'headless', url: null, locked: false })
  })

  test('headless with a front end elsewhere: "View site" opens the front end', async () => {
    await setSetting('site_url', 'https://www.example/')
    assert.deepStrictEqual(await siteInfo(), { mode: 'headless', url: 'https://www.example', locked: false })
  })

  test('a SITE_URL that is this app is not a front end', async () => {
    await setSetting('site_url', 'https://cms.example')
    assert.strictEqual((await siteInfo()).url, null)
  })

  test('turning the theme on applies at once, no rebuild or redeploy', async () => {
    await setSetting('public_theme', 'ssr')
    const { themeEnabled } = await load('src/features/theme/ThemeController.ts')
    assert.strictEqual(await themeEnabled(), true)
    assert.deepStrictEqual(await siteInfo(), { mode: 'theme', url: '/', locked: false })

    await setSetting('public_theme', '')
    assert.strictEqual((await siteInfo()).mode, 'headless')
  })

  test('PUBLIC_THEME pins it from the environment, either way', async () => {
    process.env.PUBLIC_THEME = 'ssr'
    assert.strictEqual(await site.publicSiteMode(), 'theme')

    process.env.PUBLIC_THEME = 'off'
    await setSetting('public_theme', 'ssr')
    assert.strictEqual(await site.publicSiteMode(), 'headless')
  })

  test('DISABLE_PUBLIC_SITE locks it off whatever the setting says', async () => {
    await setSetting('public_theme', 'ssr')
    await setSetting('site_url', 'https://www.example')
    process.env.DISABLE_PUBLIC_SITE = 'true'
    assert.deepStrictEqual(await siteInfo(), { mode: 'off', url: null, locked: true })
  })

  test('one renderer per site', () => {
    assert.throws(() => site.setPublicSiteRenderer(async () => true), /already registered/)
  })
})

describe('robots.txt follows it', () => {
  test('headless: this host has no pages, so nothing here is for a crawler', async () => {
    const body = await robots()
    assert.match(body, /^User-agent: \*\nDisallow: \/\n/)
    assert.doesNotMatch(body, /Allow: \/api\/v1\//)
    assert.match(body, /Sitemap: /)
  })

  test('the theme on: the pages are open, the admin and API are not', async () => {
    await setSetting('public_theme', 'ssr')
    const body = await robots()
    assert.match(body, /Disallow: \/admin\//)
    assert.doesNotMatch(body, /^Disallow: \/$/m)
  })

  test('a custom robots.txt from settings wins either way', async () => {
    await setSetting('robots_txt', 'User-agent: *\nAllow: /')
    assert.match(await robots(), /^User-agent: \*\nAllow: \//)
    await setSetting('robots_txt', null)
  })
})
