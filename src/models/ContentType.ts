/**
 * Content types — WordPress's custom post types — and their custom fields.
 *
 * Every entry of every type is a row in `posts`, told apart by
 * `posts.post_type`, so everything a post already has (status, scheduling,
 * revisions, locks, SEO, the editor) a recipe has for free. This module holds
 * what differs per type: its labels, where it lives on the public site, which
 * editor panels it supports, and the schema its custom fields are validated
 * against. See migrations 038 and 039.
 *
 * The validators are pure and live in content-type-rules.ts, re-exported
 * here, so tests drive them without a database. Imports carry `.ts` extensions so the module also loads under
 * plain Node, which is how tests/phase3-content-model.test.js exercises it.
 */

import { getDb } from '@basicbenframework/core/db'
import { insertRow } from './insert-row.ts'
import { POST_ROUTE_BASE } from './content-paths.ts'
import {
  FIELD_TYPES,
  type FieldType, type FieldDefinition, type ContentTypeRecord, type Errors
} from './content-type-rules.ts'

// The rules are part of this module's surface: importers need not know they
// live in a file of their own.
export * from './content-type-rules.ts'

interface ContentTypeRow {
  id: number
  key: string
  singular_label: string
  plural_label: string
  description: string | null
  route_base: string
  is_public: number
  hierarchical: number
  builtin: number
  sort_order: number
  supports_excerpt: number
  supports_featured_image: number
  supports_comments: number
  supports_categories: number
  supports_tags: number
  supports_custom_fields: number
}

interface FieldRow {
  id: number
  content_type_id: number
  key: string
  label: string
  type: string
  options: string | null
  required: number
  help_text: string | null
  sort_order: number
}

// --- Rows to records ---------------------------------------------------------

function shapeField(row: FieldRow): FieldDefinition {
  let options: string[] = []
  try {
    const parsed = row.options ? JSON.parse(row.options) : []
    options = Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    options = []
  }

  return {
    key: row.key,
    label: row.label,
    type: (FIELD_TYPES as readonly string[]).includes(row.type) ? (row.type as FieldType) : 'text',
    options,
    required: Boolean(Number(row.required)),
    help_text: row.help_text
  }
}

function shapeType(row: ContentTypeRow, fields: FieldDefinition[]): ContentTypeRecord {
  return {
    id: Number(row.id),
    key: row.key,
    singular_label: row.singular_label,
    plural_label: row.plural_label,
    description: row.description,
    route_base: row.route_base,
    public: Boolean(Number(row.is_public)),
    hierarchical: Boolean(Number(row.hierarchical)),
    builtin: Boolean(Number(row.builtin)),
    sort_order: Number(row.sort_order) || 0,
    supports: {
      excerpt: Boolean(Number(row.supports_excerpt)),
      featured_image: Boolean(Number(row.supports_featured_image)),
      comments: Boolean(Number(row.supports_comments)),
      categories: Boolean(Number(row.supports_categories)),
      tags: Boolean(Number(row.supports_tags)),
      custom_fields: Boolean(Number(row.supports_custom_fields))
    },
    fields
  }
}

function columnsFor(values: Omit<ContentTypeRecord, 'id' | 'fields' | 'builtin'>): Record<string, unknown> {
  return {
    key: values.key,
    singular_label: values.singular_label,
    plural_label: values.plural_label,
    description: values.description,
    route_base: values.route_base,
    is_public: values.public ? 1 : 0,
    hierarchical: values.hierarchical ? 1 : 0,
    sort_order: values.sort_order,
    supports_excerpt: values.supports.excerpt ? 1 : 0,
    supports_featured_image: values.supports.featured_image ? 1 : 0,
    supports_comments: values.supports.comments ? 1 : 0,
    supports_categories: values.supports.categories ? 1 : 0,
    supports_tags: values.supports.tags ? 1 : 0,
    supports_custom_fields: values.supports.custom_fields ? 1 : 0
  }
}

// --- Database ----------------------------------------------------------------

/**
 * Every type with its fields, in two queries however many types there are.
 *
 * Content types are a handful of rows read on most requests that touch a post,
 * so this is the one read everything else builds on; it is not cached in
 * memory because a serverless instance has no way to hear that an admin
 * changed one on another instance.
 */
async function loadAll(): Promise<ContentTypeRecord[]> {
  const db = await getDb()
  const rows = (await db.all('SELECT * FROM content_types ORDER BY sort_order ASC, id ASC')) as ContentTypeRow[]
  const fieldRows = (await db.all(
    'SELECT * FROM content_type_fields ORDER BY sort_order ASC, id ASC'
  )) as FieldRow[]

  const byType = new Map<number, FieldDefinition[]>()
  for (const row of fieldRows) {
    const list = byType.get(Number(row.content_type_id)) ?? []
    list.push(shapeField(row))
    byType.set(Number(row.content_type_id), list)
  }

  return rows.map((row) => shapeType(row, byType.get(Number(row.id)) ?? []))
}

export const ContentType = {
  async all(options: { publicOnly?: boolean } = {}): Promise<ContentTypeRecord[]> {
    const types = await loadAll()
    return options.publicOnly ? types.filter((type) => type.public) : types
  },

  async find(id: number): Promise<ContentTypeRecord | undefined> {
    return (await loadAll()).find((type) => type.id === id)
  },

  async findByKey(key: string): Promise<ContentTypeRecord | undefined> {
    return (await loadAll()).find((type) => type.key === key)
  },

  /** Which type owns a route base, for the theme's `/:base/:slug`. */
  async findByRouteBase(routeBase: string): Promise<ContentTypeRecord | undefined> {
    return (await loadAll()).find((type) => type.route_base === routeBase)
  },

  /** Posts of a type, trashed ones included — a type with any cannot be deleted. */
  async postCount(key: string): Promise<number> {
    const db = await getDb()
    const row = await db.get('SELECT COUNT(*) AS total FROM posts WHERE post_type = ?', [key])
    return Number(row?.total) || 0
  },

  /** Is this key or route base taken by a type other than `excludeId`? */
  async clashes(values: { key: string; route_base: string }, excludeId?: number): Promise<Errors> {
    const types = await loadAll()
    const errors: Errors = {}
    const others = types.filter((type) => type.id !== excludeId)

    if (others.some((type) => type.key === values.key)) errors.key = ['A content type with this key already exists']
    if (others.some((type) => type.route_base === values.route_base)) errors.route_base = ['Another content type already lives at this route base']

    return errors
  },

  async create(values: Omit<ContentTypeRecord, 'id' | 'fields' | 'builtin'> & { fields?: FieldDefinition[] }): Promise<ContentTypeRecord> {
    // Through the query builder, which appends RETURNING id on Postgres.
    const result = await insertRow('content_types', { ...columnsFor(values), builtin: 0 })
    const id = Number(result.lastInsertRowid)

    if (values.fields) await this.replaceFields(id, values.fields)

    return (await this.find(id))!
  },

  async update(id: number, values: Omit<ContentTypeRecord, 'id' | 'fields' | 'builtin'> & { fields?: FieldDefinition[] }): Promise<ContentTypeRecord> {
    const db = await getDb()
    const columns = columnsFor(values)
    const keys = Object.keys(columns)

    await db.run(
      `UPDATE content_types SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      [...keys.map((key) => columns[key]), new Date().toISOString(), id]
    )

    if (values.fields) await this.replaceFields(id, values.fields)

    return (await this.find(id))!
  },

  /**
   * Replace a type's field list.
   *
   * Rebuilt rather than diffed, for the same reason categories are: the editor
   * sends the whole list, and a merge would make removing a field do nothing.
   * Stored values on posts are left alone — `publicFieldValues` stops a removed
   * field being published, and re-adding it brings the values back.
   */
  async replaceFields(typeId: number, fields: FieldDefinition[]): Promise<void> {
    const db = await getDb()
    await db.run('DELETE FROM content_type_fields WHERE content_type_id = ?', [typeId])

    for (const [index, field] of fields.entries()) {
      await db.run(
        `INSERT INTO content_type_fields (content_type_id, key, label, type, options, required, help_text, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [typeId, field.key, field.label, field.type, field.options.length ? JSON.stringify(field.options) : null,
          field.required ? 1 : 0, field.help_text, index]
      )
    }
  },

  async delete(id: number): Promise<void> {
    const db = await getDb()
    await db.run('DELETE FROM content_type_fields WHERE content_type_id = ?', [id])
    await db.run('DELETE FROM taxonomy_content_types WHERE content_type_id = ?', [id])
    await db.run('DELETE FROM content_types WHERE id = ? AND builtin = 0', [id])
  }
}

/**
 * A type's route base, or null when the type is unknown.
 *
 * Exported on its own because the redirect helper needs exactly this and
 * nothing else about the type.
 */
export async function routeBaseFor(key: string): Promise<string | null> {
  if (key === 'post') return POST_ROUTE_BASE
  const db = await getDb()
  const row = await db.get('SELECT route_base FROM content_types WHERE key = ?', [key])
  return row?.route_base ?? null
}
