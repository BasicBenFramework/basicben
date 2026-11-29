/**
 * The CMS's roles, capabilities and API token scopes.
 *
 * Core checks permissions (`can`, `requireCapability`, `hasScope`) but no
 * longer owns the words: this module is where the CMS says what a post, a
 * page, an editor or `content:read` is, and `installPermissions()` hands that
 * to core. The values are the WordPress-style set core used to define itself,
 * so stored roles and issued tokens mean what they meant before.
 *
 * Installed on import. src/config.ts imports this module, and every process
 * (the server, the CLI, the migrator, the admin build) loads the site's
 * config, so no check ever runs against core's defaults instead.
 */
import { definePermissions } from '@basicbenframework/core/auth/permissions'
import { defineScopes } from '@basicbenframework/core/auth/api-tokens'

export const ROLES = {
  ADMIN: 'admin',
  EDITOR: 'editor',
  AUTHOR: 'author',
  CONTRIBUTOR: 'contributor',
  SUBSCRIBER: 'subscriber'
} as const

export type Role = (typeof ROLES)[keyof typeof ROLES]

/** The role a new account gets. */
export const DEFAULT_ROLE: Role = ROLES.SUBSCRIBER

/** Every capability the CMS checks. `.own` grants the action on your own records only. */
export const CAPABILITIES = [
  'post.create', 'post.edit', 'post.edit.own', 'post.publish',
  'post.delete', 'post.delete.own',
  'page.create', 'page.edit', 'page.edit.own', 'page.publish',
  'page.delete', 'page.delete.own',
  'category.manage', 'tag.manage',
  'comment.create', 'comment.moderate',
  'media.upload', 'media.delete', 'media.delete.own',
  'settings.manage', 'plugin.manage',
  'user.manage'
]

export const ROLE_CAPABILITIES: Record<Role, string[]> = {
  [ROLES.ADMIN]: ['*'],

  [ROLES.EDITOR]: [
    'post.create', 'post.edit', 'post.publish', 'post.delete',
    'page.create', 'page.edit', 'page.publish', 'page.delete',
    'category.manage', 'tag.manage',
    'comment.create', 'comment.moderate',
    'media.upload', 'media.delete'
  ],

  [ROLES.AUTHOR]: [
    'post.create', 'post.edit.own', 'post.publish', 'post.delete.own',
    'comment.create',
    'media.upload', 'media.delete.own'
  ],

  // Writes drafts but cannot publish them, and cannot upload media.
  [ROLES.CONTRIBUTOR]: [
    'post.create', 'post.edit.own', 'post.delete.own',
    'comment.create'
  ],

  [ROLES.SUBSCRIBER]: ['comment.create']
}

/** What an account may do before it has confirmed its address: see itself, and ask for another mail. */
export const UNVERIFIED_CAPABILITIES = ['profile.view', 'profile.edit', 'verification.resend']

/** The scopes an API token may hold. Writing implies reading. */
export const SCOPES = {
  CONTENT_READ: 'content:read',
  CONTENT_WRITE: 'content:write',
  MEDIA_READ: 'media:read',
  MEDIA_WRITE: 'media:write'
} as const

export const ALL_SCOPES: string[] = Object.values(SCOPES)

const SCOPE_IMPLIES = {
  [SCOPES.CONTENT_WRITE]: [SCOPES.CONTENT_READ],
  [SCOPES.MEDIA_WRITE]: [SCOPES.MEDIA_READ]
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.values(ROLES).includes(value as Role)
}

/** Hand the CMS's vocabulary to core. Idempotent; runs on import. */
export function installPermissions(): void {
  definePermissions({
    roles: ROLE_CAPABILITIES,
    defaultRole: DEFAULT_ROLE,
    capabilities: CAPABILITIES,
    unverified: UNVERIFIED_CAPABILITIES
  })
  defineScopes(ALL_SCOPES, { implies: SCOPE_IMPLIES })
}

installPermissions()
