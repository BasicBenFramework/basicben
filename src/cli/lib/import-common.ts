/**
 * Plumbing shared by every importer: argument parsing, schema-tolerant row
 * writes, timestamps, the dry run, and the summary report.
 *
 * ## Schema tolerance
 *
 * Rows are filtered to the columns the target table actually has before they
 * are written. Importers run against databases at whatever migration they
 * happen to be at, and features land as new columns all the time; a column
 * the importer knows about and the database does not is dropped, not fatal.
 */

import { randomBytes } from 'node:crypto'
import { parseArgs as parseNodeArgs, type ParseArgsOptionsConfig } from 'node:util'
import { columnsOf } from '../../ops/export-data.ts'
import { uniqueSlug as sharedUniqueSlug, type Sluggable } from '../../models/derive.ts'

type Awaitable<T> = T | Promise<T>

/** A row as an adapter returns it. */
export type DbRow = Record<string, unknown>

/** What a statement reports. Postgres may report no id; see `insertRow`. */
export interface RunResult {
  lastInsertRowid?: number | bigint | string | null
  changes?: number | bigint
}

/**
 * The database handle the CLI works through: core's adapters (SQLite, Turso,
 * Postgres) and the transaction handle each passes to its callback. SQLite
 * answers synchronously outside a transaction, so every call is awaited.
 */
export interface CliDb {
  driver?: string
  run(sql: string, params?: unknown[]): Awaitable<RunResult>
  get(sql: string, params?: unknown[]): Awaitable<DbRow | undefined>
  all(sql: string, params?: unknown[]): Awaitable<DbRow[]>
  exec(sql: string): Awaitable<unknown>
  transaction<T>(fn: (tx: CliDb) => Promise<T>): Promise<T>
}

export interface ArgSpec<F extends string, O extends string> {
  /** Boolean `--flag`s; each is reported, false when absent. */
  flags?: readonly F[]
  /** `--option value` (or `--option=value`); absent ones are left out. */
  options?: readonly O[]
}

export interface ParsedArgs<F extends string, O extends string> {
  flags: Record<F, boolean>
  options: Partial<Record<O, string>>
  positional: string[]
}

/**
 * Parse `--flag` and `--option value` arguments, with node:util's parser.
 *
 * Strict: an option the command does not take is an error ("Unknown
 * option"), as is an option missing its value. Positionals may come anywhere.
 * `--no-authors` and friends are flags in their own right, not negations.
 */
export function parseArgs<F extends string = never, O extends string = never>(
  argv: string[],
  spec: ArgSpec<F, O> = {}
): ParsedArgs<F, O> {
  const config: ParseArgsOptionsConfig = {}
  for (const name of spec.flags ?? []) config[name] = { type: 'boolean' }
  for (const name of spec.options ?? []) config[name] = { type: 'string' }

  const { values, positionals } = parseNodeArgs({ args: argv, options: config, strict: true, allowPositionals: true })

  const flags = Object.fromEntries((spec.flags ?? []).map((f) => [f, values[f] === true])) as Record<F, boolean>
  const options: Partial<Record<O, string>> = {}
  for (const name of spec.options ?? []) {
    const value = values[name]
    if (typeof value === 'string') options[name] = value
  }

  return { flags, options, positional: positionals }
}

const columnCache = new WeakMap<CliDb, Map<string, Set<string>>>()

/** The target table's columns, asked once per table per connection. */
export async function tableColumns(db: CliDb, table: string): Promise<Set<string>> {
  let perDb = columnCache.get(db)
  if (!perDb) columnCache.set(db, (perDb = new Map()))
  let columns = perDb.get(table)
  if (!columns) perDb.set(table, (columns = new Set(await columnsOf(db, table))))
  return columns
}

/** Forget cached columns — for tests that migrate between runs. */
export function clearColumnCache(db: CliDb): void {
  columnCache.delete(db)
}

/** Keep only the keys the table has, and drop undefined values. */
async function fit(db: CliDb, table: string, row: DbRow): Promise<DbRow> {
  const columns = await tableColumns(db, table)
  return Object.fromEntries(
    Object.entries(row).filter(([key, value]) => columns.has(key) && value !== undefined)
  )
}

const quote = (name: string): string => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Refusing identifier: ${name}`)
  return `"${name}"`
}

/**
 * Insert a row and return its id.
 *
 * `RETURNING id` on Postgres, because its adapter only learns the new id from
 * a returned row — a bare INSERT there writes the row and reports null, and
 * the failure surfaces later as a foreign key pointing at nothing.
 */
// Not models/insert-row.ts: that one expects every table to have an `id`
// and its caller to have filtered the columns; this one does both itself.
export async function insertRow(db: CliDb, table: string, row: DbRow): Promise<number | null> {
  const data = await fit(db, table, row)
  const keys = Object.keys(data)
  const columns = await tableColumns(db, table)
  const returning = (db.driver === 'postgres' || db.driver === 'pg') && columns.has('id') ? ' RETURNING id' : ''

  const result = await db.run(
    `INSERT INTO ${quote(table)} (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})${returning}`,
    Object.values(data)
  )

  return result.lastInsertRowid === null || result.lastInsertRowid === undefined
    ? null
    : Number(result.lastInsertRowid)
}

/** Update a row by id with whichever of `row`'s columns the table has. */
export async function updateRow(db: CliDb, table: string, id: unknown, row: DbRow): Promise<void> {
  const data = await fit(db, table, row)
  delete data.id
  const keys = Object.keys(data)
  if (keys.length === 0) return

  await db.run(
    `UPDATE ${quote(table)} SET ${keys.map((k) => `${quote(k)} = ?`).join(', ')} WHERE id = ?`,
    [...Object.values(data), id]
  )
}

/**
 * A stored timestamp, as the app writes them: ISO-8601 UTC with a `Z`.
 *
 * Accepts what the sources produce — ISO strings, WordPress's zone-less
 * `YYYY-MM-DD HH:MM:SS` (read as UTC, so pass the `_gmt` field), Ghost's
 * millisecond ISO — and returns null for nothing or nonsense, including
 * WordPress's `0000-00-00 00:00:00` for "never".
 */
export function toTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'string' && value.startsWith('0000-00-00')) return null

  const text = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value

  const date = new Date(text as string | number | Date)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * The object key behind a media URL.
 *
 * `https://cdn.example.com/2025/11/x.jpeg` is stored as `2025/11/x.jpeg`,
 * because `publicUrl()` prepends the configured domain. Storing the absolute
 * URL instead would produce `/uploads/https%3A%2F%2F...` on any driver.
 */
export function objectKey(url: string): string | null {
  try {
    const key = decodeURIComponent(new URL(url).pathname.replace(/^\/+/, ''))
    return key || null
  } catch {
    return null
  }
}

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  pdf: 'application/pdf', zip: 'application/zip'
}

/** A MIME type from a file name, for sources that do not say. */
export function mimeFromName(name: unknown): string | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(String(name ?? ''))?.[1]?.toLowerCase()
  return (ext && MIME[ext]) || null
}

/**
 * A password hash no password can match.
 *
 * Imported authors get an account so their posts keep a byline, but nobody
 * chose a password for it, and inventing one would mean an account anyone
 * holding the importer's output could sign in to. A stored hash has six
 * colon-separated parts; this has two, so `verifyPassword` rejects it before
 * doing any work. The owner signs in by resetting the password, which proves
 * they control the address.
 */
export function unusablePassword(): string {
  return `!imported:${randomBytes(18).toString('hex')}`
}

/**
 * A slug not yet used in `table`, built from `base`: the CMS's own
 * `uniqueSlug` (`jane`, `jane-2`), run against the import's handle so it sees
 * rows written earlier in the same transaction.
 */
export async function uniqueSlug(db: CliDb, table: Sluggable, base: string | null | undefined, fallback = 'item'): Promise<string> {
  return sharedUniqueSlug(table, base || '', { db, fallback })
}

/** Thrown inside a dry run's transaction to roll everything back. */
class DryRunRollback extends Error {}

/**
 * Run `fn`, writing nothing if `dryRun` is set.
 *
 * A dry run executes the real import inside a transaction and rolls it back,
 * rather than following a separate "pretend" code path. Two paths drift — the
 * pretend one forgets a dedupe rule and reports creates the real one would
 * have skipped — so this reports exactly what a real run would do, because it
 * *is* a real run, undone.
 */
export async function withDryRun<T>(db: CliDb, dryRun: boolean, fn: (db: CliDb) => Promise<T>): Promise<T> {
  if (!dryRun) return fn(db)

  let result: T | undefined

  try {
    await db.transaction(async (tx) => {
      result = await fn(tx)
      throw new DryRunRollback()
    })
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error
  }

  // Set before the rollback is thrown, so always there by now.
  return result as T
}

/**
 * Counts of what happened to each kind of thing, plus notes worth reading.
 *
 * Every importer prints the same shape, so a dry run of a WXR file and of a
 * Ghost export can be compared line for line.
 */
export class Report {
  counts: Record<string, Record<string, number>> = {}
  notes: string[] = []
  noteCounts = new Map<string, number>()

  count(entity: string, outcome: string, n = 1): void {
    this.counts[entity] ??= {}
    this.counts[entity][outcome] = (this.counts[entity][outcome] ?? 0) + n
  }

  /** A note, collapsed by text so one gap does not print a thousand times. */
  note(text: string): void {
    if (!this.noteCounts.has(text)) this.notes.push(text)
    this.noteCounts.set(text, (this.noteCounts.get(text) ?? 0) + 1)
  }

  get(entity: string, outcome: string): number {
    return this.counts[entity]?.[outcome] ?? 0
  }

  toString(): string {
    const lines = Object.entries(this.counts).map(([entity, outcomes]) => {
      const parts = Object.entries(outcomes).map(([outcome, n]) => `${n} ${outcome}`)
      return `  ${entity.padEnd(12)} ${parts.join(', ')}`
    })

    const notes = this.notes.map((text) => {
      const n = this.noteCounts.get(text) ?? 0
      return `  - ${text}${n > 1 ? ` (x${n})` : ''}`
    })

    return [
      'Summary:',
      ...(lines.length ? lines : ['  nothing to import']),
      ...(notes.length ? ['', 'Notes:', ...notes] : [])
    ].join('\n')
  }
}

/**
 * The account imported content falls back to: the first admin.
 *
 * Required, not optional — a post must have an author, and making one up is
 * not this script's business.
 */
export interface Author {
  id: number
  name: string
  email: string
}

export async function defaultAuthor(db: CliDb): Promise<Author | undefined> {
  return (await db.get(
    "SELECT id, name, email FROM users WHERE role IN ('admin', 'owner') ORDER BY id ASC LIMIT 1"
  )) as Author | undefined
}

export const NO_ADMIN_MESSAGE =
  'No admin user exists yet. Start the CMS and register — the first account\n' +
  'created becomes the admin — then run this again so imported content has\n' +
  'an author.'
