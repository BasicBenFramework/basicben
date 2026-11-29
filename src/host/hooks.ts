/**
 * The CMS's hook names: the content lifecycle it fires, which a site's own
 * hooks.ts and the features listen to.
 *
 * The vocabulary belongs to the CMS, not the framework: core never fires
 * these (it declares them in its `HOOKS` for historical reasons, and will
 * drop them). The strings are exactly core 0.10's, so a listener registered
 * with core's `HOOKS.POST_CREATED` and one registered with
 * `CMS_HOOKS.POST_CREATED` are the same listener — tests/hook-coverage.test.js
 * holds the two in step.
 *
 * The hook *manager* is still core's (`hooks` from
 * `@basicbenframework/core/hooks`), and so are the framework's own hooks —
 * `HOOKS.REQUEST_BEFORE`, `HOOKS.SERVER_STARTED`, `HOOKS.MAIL_SENDING` and the
 * rest of the server and mail lifecycle.
 *
 * `*.creating`, `*.updating` and `*.deleting` are filters a listener can use
 * to refuse the write (services/write-hooks.ts); the rest are notifications.
 *
 * No imports, so anything can depend on it.
 */
export const CMS_HOOKS = {
  // Content, as rendered and stored. `content.save` filters the HTML a post
  // or page is about to store; `content.delete` follows a page's deletion.
  CONTENT_SAVE: 'content.save',
  CONTENT_DELETE: 'content.delete',

  // Posts
  POST_CREATING: 'post.creating',
  POST_CREATED: 'post.created',
  POST_UPDATING: 'post.updating',
  POST_UPDATED: 'post.updated',
  POST_DELETING: 'post.deleting',
  POST_DELETED: 'post.deleted',

  // Pages
  PAGE_CREATING: 'page.creating',
  PAGE_CREATED: 'page.created',
  PAGE_UPDATING: 'page.updating',
  PAGE_UPDATED: 'page.updated',
  PAGE_DELETING: 'page.deleting',
  PAGE_DELETED: 'page.deleted',

  // Comments
  COMMENT_CREATING: 'comment.creating',
  COMMENT_CREATED: 'comment.created',
  COMMENT_APPROVED: 'comment.approved',
  COMMENT_DELETED: 'comment.deleted',

  // Media. The framework declares `media.uploading`, which its storage layer
  // runs; these are the library's own writes.
  MEDIA_CREATING: 'media.creating',
  MEDIA_UPDATING: 'media.updating',
  MEDIA_DELETING: 'media.deleting',
  MEDIA_UPLOADED: 'media.uploaded',
  MEDIA_DELETED: 'media.deleted',

  // Accounts
  AUTH_LOGIN: 'auth.login',
  AUTH_LOGOUT: 'auth.logout',
  AUTH_REGISTER: 'auth.register',
  EMAIL_VERIFICATION_SENT: 'email.verification.sent',
  EMAIL_VERIFIED: 'email.verified',

  // The admin. `admin.menu` and `admin.dashboard` are filters.
  ADMIN_MENU: 'admin.menu',
  ADMIN_DASHBOARD: 'admin.dashboard',
  ADMIN_INIT: 'admin.init'
} as const

export type CmsHook = (typeof CMS_HOOKS)[keyof typeof CMS_HOOKS]
