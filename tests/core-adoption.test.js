/**
 * The CMS on core 0.11's APIs, exercised for real rather than by reading
 * source: its own roles and scopes installed into core, settings secrets on
 * core's seal (and still readable when written by the CMS's old code),
 * invitations on core's token functions, mail templates through core's
 * directory list, MySendbox signatures through core's verifier, and request
 * bodies narrowed by validate().values.
 *
 * Real modules over a scratch database, as post-filters.test.js does.
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const load = (path) => import(pathToFileURL(join(ROOT, path)).href)

const scratch = mkdtempSync(join(tmpdir(), 'basicben-adoption-'))
process.env.DATABASE_URL = join(scratch, 'test.sqlite')
process.env.APP_KEY = 'adoption-test-key-that-is-long-enough-to-sign-with'
process.env.APP_URL = 'https://cms.example'

let db

function response() {
  return {
    status: 200,
    json(data, status = 200) { this.body = data; this.status = status },
    setHeader() {}
  }
}

before(async () => {
  const { createMigrator } = await load('node_modules/@basicbenframework/core/src/db/migrator.js')
  await (await createMigrator()).migrate()
  db = await (await import('@basicbenframework/core/db')).getDb()
})

after(() => rmSync(scratch, { recursive: true, force: true }))

describe('permissions', () => {
  test('loading the site config installs the CMS vocabulary into core', async () => {
    await load('src/config.ts')
    const { getPermissions, can } = await import('@basicbenframework/core/auth/permissions')
    const { getScopes } = await import('@basicbenframework/core/auth/api-tokens')
    const cms = await load('src/auth/permissions.ts')

    const active = getPermissions()
    assert.deepStrictEqual(active.roles.sort(), Object.values(cms.ROLES).sort())
    assert.strictEqual(active.defaultRole, cms.DEFAULT_ROLE)
    assert.deepStrictEqual(active.capabilities.sort(), [...cms.CAPABILITIES].sort())
    assert.ok(!active.capabilities.includes('update.manage'), 'the update system is long gone')
    assert.deepStrictEqual(getScopes().scopes.sort(), [...cms.ALL_SCOPES].sort())

    const user = (role) => ({ id: 1, role, email_verified: true })
    assert.ok(can(user('editor'), 'post.publish'))
    assert.ok(!can(user('contributor'), 'post.publish'))
    assert.ok(can(user('admin'), 'anything.at.all'))
  })
})

describe('settings secrets', () => {
  /** What src/site/secrets.ts wrote before it used core's seal. */
  function legacyEncrypt(plain, appKey) {
    const key = createHash('sha256').update(`basicben-cms settings v1\0${appKey}`).digest()
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return 'enc:v1:' + [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.')
  }

  test('values stored by earlier versions still open', async () => {
    const { decryptSecret, encryptSecret, isEncrypted } = await load('src/site/secrets.ts')
    const stored = legacyEncrypt('r2-secret-key', process.env.APP_KEY)

    assert.ok(isEncrypted(stored))
    assert.strictEqual(decryptSecret(stored), 'r2-secret-key')
    assert.strictEqual(decryptSecret(encryptSecret('round trip')), 'round trip')
    assert.strictEqual(decryptSecret(stored, 'another-app-key-entirely-and-long-enough'), null)
    assert.strictEqual(decryptSecret('plain text'), null)
  })
})

describe('invitations', () => {
  test('list, peek, replace, revoke, spend and release through core tokens', async () => {
    const inv = await load('src/services/invitations.ts')
    const inviter = Number((await db.run(
      "INSERT INTO users (name, email, password, role, email_verified, slug) VALUES ('Ada', 'ada@example.test', 'x', 'admin', 1, 'ada')"
    )).lastInsertRowid)

    await inv.invite({ id: inviter, name: 'Ada' }, { email: 'bo@example.test', role: 'editor', name: 'Bo' })
    let pending = await inv.pendingInvitations()
    assert.strictEqual(pending.length, 1)
    assert.strictEqual(pending[0].invited_by, 'Ada')
    assert.deepStrictEqual(pending[0].meta, { email: 'bo@example.test', role: 'editor', name: 'Bo' })

    // A second invitation to the same address replaces the first.
    await inv.invite({ id: inviter, name: 'Ada' }, { email: 'BO@example.test', role: 'author' })
    pending = await inv.pendingInvitations()
    assert.strictEqual(pending.length, 1)
    assert.strictEqual(pending[0].meta.role, 'author')

    assert.strictEqual(await inv.revokeInvitation(pending[0].id), true)
    assert.strictEqual(await inv.revokeInvitation(pending[0].id), false)
    assert.deepStrictEqual(await inv.pendingInvitations(), [])

    // The link itself: peeking does not spend it; redeeming does; releasing hands it back.
    const { issueToken } = await import('@basicbenframework/core/auth/tokens')
    const { token } = await issueToken(inviter, inv.INVITATION_KIND, {
      ttl: 60_000,
      metadata: { email: 'cy@example.test', role: 'author', name: null }
    })
    const peeked = await inv.peekInvitation(token)
    assert.strictEqual(peeked.meta.email, 'cy@example.test')
    assert.ok(await inv.peekInvitation(token), 'a peek leaves it live')
    assert.strictEqual(await inv.redeemInvitation(token), true)
    assert.strictEqual(await inv.peekInvitation(token), null)
    await inv.releaseInvitation(peeked.hash)
    assert.ok(await inv.peekInvitation(token), 'released, it works again')
    assert.strictEqual(await inv.peekInvitation('not-a-token'), null)
  })
})

describe('mail templates', () => {
  test("each part comes from the site's mail/ when it has one, else the CMS's", async () => {
    const { renderMail } = await load('src/site/mail-templates.ts')
    const site = join(scratch, 'site')
    mkdirSync(join(site, 'mail'), { recursive: true })
    writeFileSync(join(site, 'mail', 'invitation.txt'), 'Ours: {{inviteUrl}}')

    const cwd = process.cwd()
    process.chdir(site)
    try {
      const parts = renderMail('invitation', { inviteUrl: 'https://cms.example/invite/x', siteName: 'Site', inviterName: 'Ada', roleLabel: 'an editor' })
      assert.strictEqual(parts.text, 'Ours: https://cms.example/invite/x')
      assert.match(parts.html, /https:\/\/cms\.example\/invite\/x/)
      assert.throws(() => renderMail('no-such-template'), /no-such-template/)
    } finally {
      process.chdir(cwd)
    }
  })
})

describe('MySendbox signatures', () => {
  test('verified by core: fresh and exact only', async () => {
    const { verifySignature } = await load('src/features/mysendbox/webhook.ts')
    const secret = 'whsec_test'
    const body = '{"type":"contact.updated"}'
    const now = 1_800_000_000
    const header = (t, b = body) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${b}`).digest('hex')}`

    assert.ok(verifySignature(secret, body, header(now), now * 1000))
    assert.ok(verifySignature(secret, body, header(now - 299), now * 1000))
    assert.ok(!verifySignature(secret, body, header(now - 301), now * 1000), 'stale')
    assert.ok(!verifySignature(secret, body + ' ', header(now), now * 1000), 'body changed')
    assert.ok(!verifySignature('other', body, header(now), now * 1000), 'wrong secret')
    assert.ok(!verifySignature(secret, body, 'garbage', now * 1000))
    assert.ok(!verifySignature('', body, header(now), now * 1000))
  })
})

describe('request bodies narrowed by validate().values', () => {
  test('a tag takes only its declared fields, and refuses a slug that is not a string', async () => {
    const { TagController } = await load('src/controllers/TagController.ts')

    const bad = response()
    await TagController.store({ params: {}, query: {}, headers: {}, body: { name: 'Hello', slug: 42 } }, bad)
    assert.strictEqual(bad.status, 422)
    assert.ok(bad.body.errors.slug)

    const ok = response()
    await TagController.store({ params: {}, query: {}, headers: {}, body: { name: 'Hello there', id: 999, created_at: 'x' } }, ok)
    assert.strictEqual(ok.status, 201, JSON.stringify(ok.body))
    assert.notStrictEqual(ok.body.tag.id, 999)
    assert.strictEqual(ok.body.tag.slug, 'hello-there')
  })
})
