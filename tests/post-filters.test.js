/**
 * The feeds and the content API narrow posts with one filter builder
 * (`postFilterWhere`), so `/feed.json?category=x` and
 * `/api/v1/posts?category=x` select the same posts. They had forked: the feed
 * matched `posts.category_id` as well as the join table and took slugs only;
 * the API matched only `post_categories` and took a slug or an id.
 *
 * Real modules over a scratch database, as access.test.js does.
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const load = (path) => import(pathToFileURL(join(ROOT, path)).href)

const scratch = mkdtempSync(join(tmpdir(), 'basicben-filters-'))
process.env.DATABASE_URL = join(scratch, 'test.sqlite')
process.env.APP_KEY = 'filters-test-key-that-is-long-enough-to-sign-with'
process.env.SITE_URL = 'https://site.example'

let db, PostController, PublicApiController, FeedController
const ids = {}

function response() {
  return {
    status: 200,
    statusCode: 200,
    headers: {},
    json(data, status = 200) { this.body = data; this.status = status },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    end(text) { this.text = text; this.status = this.statusCode },
    send(text) { this.text = text }
  }
}

async function addUser(name, role) {
  const result = await db.run(
    'INSERT INTO users (name, email, password, role, email_verified, slug) VALUES (?, ?, ?, ?, 1, ?)',
    [name, `${name.toLowerCase()}@example.test`, 'x', role, name.toLowerCase()]
  )
  return Number(result.lastInsertRowid)
}

async function addPost(userId, slug, { categories = [], tags = [] } = {}) {
  const res = response()
  await PostController.store({
    method: 'POST', params: {}, query: {}, headers: {},
    userId, user: { id: userId, role: 'editor', email_verified: true },
    body: { title: slug, slug, content: `Body of ${slug}.`, status: 'published', category_ids: categories, tag_ids: tags }
  }, res)
  assert.strictEqual(res.status, 201, JSON.stringify(res.body))
  return res.body.post.id
}

/** The slugs each surface returns for one query, sorted. */
async function selected(query) {
  const api = response()
  await PublicApiController.posts({ query: { per_page: '100', ...query }, params: {}, headers: {} }, api)
  const feed = response()
  await FeedController.json({ query, params: {}, headers: {} }, feed)
  return {
    api: api.body.data.map((post) => post.slug).sort(),
    feed: feed.status === 404 ? null : feed.body.items.map((item) => item.url.split('/').pop()).sort()
  }
}

before(async () => {
  const { createMigrator } = await load('node_modules/@basicbenframework/core/src/db/migrator.js')
  await (await createMigrator()).migrate()
  db = await (await import('@basicbenframework/core/db')).getDb()

  ;({ PostController } = await load('src/controllers/PostController.ts'))
  ;({ PublicApiController } = await load('src/controllers/PublicApiController.ts'))
  ;({ FeedController } = await load('src/controllers/FeedController.ts'))

  ids.editor = await addUser('Edna', 'editor')
  ids.writer = await addUser('Wren', 'author')

  for (const [name, slug] of [['News', 'news'], ['Jobs', 'jobs']]) {
    ids[slug] = Number((await db.run('INSERT INTO categories (name, slug) VALUES (?, ?)', [name, slug])).lastInsertRowid)
  }
  ids.tag = Number((await db.run("INSERT INTO tags (name, slug) VALUES ('Remote', 'remote')")).lastInsertRowid)

  // Primary category News, also filed under Jobs.
  await addPost(ids.editor, 'both', { categories: [ids.news, ids.jobs], tags: [ids.tag] })
  await addPost(ids.editor, 'news-only', { categories: [ids.news] })
  await addPost(ids.writer, 'jobs-only', { categories: [ids.jobs], tags: [ids.tag] })
  await addPost(ids.writer, 'unfiled')

  // A row whose primary category was written without its join-table row —
  // only possible from outside the CMS. The join table is authoritative
  // (migration 019), so neither surface lists it under News.
  const stray = await addPost(ids.editor, 'stray')
  await db.run('UPDATE posts SET category_id = ? WHERE id = ?', [ids.news, stray])
})

after(() => rmSync(scratch, { recursive: true, force: true }))

describe('the feed and the content API select the same posts', () => {
  for (const [label, query, expected] of [
    ['?category= by slug, matching any of a post\'s categories', { category: 'jobs' }, ['both', 'jobs-only']],
    ['?category= on the primary category, from the join table', { category: 'news' }, ['both', 'news-only']],
    ['?tag= by slug', { tag: 'remote' }, ['both', 'jobs-only']],
    ['?author= by slug', { author: 'wren' }, ['jobs-only', 'unfiled']],
    ['two filters at once', { category: 'jobs', author: 'edna' }, ['both']]
  ]) {
    test(label, async () => {
      const { api, feed } = await selected(query)
      assert.deepStrictEqual(api, expected)
      assert.deepStrictEqual(feed, api)
    })
  }

  test('ids work on both, as slugs do', async () => {
    for (const query of [{ category: String(ids.jobs) }, { tag: String(ids.tag) }, { author: String(ids.writer) }]) {
      const { api, feed } = await selected(query)
      assert.ok(api.length > 0, JSON.stringify(query))
      assert.deepStrictEqual(feed, api, JSON.stringify(query))
    }
  })

  test('an unknown slug is an empty listing on the API and a 404 on the feed', async () => {
    const { api, feed } = await selected({ category: 'nope' })
    assert.deepStrictEqual(api, [])
    assert.strictEqual(feed, null)
  })

  test('the API keeps its documented page size; the admin keeps its own', async () => {
    const { paginationFrom, PUBLIC_PER_PAGE, DEFAULT_PER_PAGE } = await load('src/models/pagination.ts')
    assert.strictEqual(paginationFrom({}, PUBLIC_PER_PAGE).perPage, 10)
    assert.strictEqual(paginationFrom({}).perPage, DEFAULT_PER_PAGE)
    assert.strictEqual(DEFAULT_PER_PAGE, 20)

    const api = response()
    await PublicApiController.posts({ query: {}, params: {}, headers: {} }, api)
    assert.deepStrictEqual(api.body.meta, { page: 1, per_page: 10, total: 5, total_pages: 1 })
  })
})
