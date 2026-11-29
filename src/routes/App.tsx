import { useEffect } from 'react'
import { createClientApp, useNavigate, useParams } from '@basicbenframework/core/client'

/**
 * Mirrors the framework's RouteDefinition, which its client entry point does
 * not re-export. Declared here only so the conditional route maps below can be
 * annotated: without an annotation TypeScript widens every key of a spread
 * conditional to `Type | undefined`, which the router's own signature refuses.
 */
type RouteDefinition =
  | React.ComponentType<any>
  | {
      component: React.ComponentType<any>
      auth?: boolean
      guest?: boolean
      layout?: React.ComponentType<any> | null
    }
import { AuthLayout } from '../client/layouts/AuthLayout.tsx'
import { ToastProvider } from '../client/contexts/ToastContext.tsx'
import { Auth } from '../client/pages/Auth.tsx'
import { AcceptInvite } from '../client/pages/AcceptInvite.tsx'
import { ForgotPassword } from '../client/pages/ForgotPassword.tsx'
import { ResetPassword } from '../client/pages/ResetPassword.tsx'
import { Profile } from '../client/pages/Profile.tsx'

// Admin pages
import AdminDashboard from '../client/pages/admin/Dashboard.tsx'
import AdminPosts from '../client/pages/admin/Posts.tsx'
import AdminContentTypes from '../client/pages/admin/ContentTypes.tsx'
import AdminTaxonomies from '../client/pages/admin/Taxonomies.tsx'
import AdminPostEditor from '../client/pages/admin/PostEditor.tsx'
import AdminPages from '../client/pages/admin/Pages.tsx'
import AdminCategories from '../client/pages/admin/Categories.tsx'
import AdminTags from '../client/pages/admin/Tags.tsx'
import AdminComments from '../client/pages/admin/Comments.tsx'
import AdminMedia from '../client/pages/admin/Media.tsx'
import AdminTokens from '../client/pages/admin/Tokens.tsx'
import AdminUsers from '../client/pages/admin/Users.tsx'
import AdminSettings from '../client/pages/admin/Settings.tsx'
import AdminNavigation from '../client/pages/admin/Navigation.tsx'
import AdminRedirects from '../client/pages/admin/Redirects.tsx'
import AdminSnippets from '../client/pages/admin/Snippets.tsx'
import AdminTools from '../client/pages/admin/Tools.tsx'
import AdminHealth from '../client/pages/admin/Health.tsx'
import AdminApiReference from '../client/pages/admin/ApiReference.tsx'
import { featurePages } from '../client/host/index.ts'

// Features' admin screens were registered by src/main.tsx before it imported
// this module, so featurePages() below already lists them.

/**
 * A path that moved: replace it with its new home, keeping its params. The
 * router has no redirect entry of its own, so this is a route whose component
 * navigates once, with `replace` so Back does not land on it again.
 */
function redirectTo(target: (params: Record<string, string>) => string): React.ComponentType {
  return function Redirect() {
    const navigate = useNavigate()
    const params = useParams() as Record<string, string>
    const to = target(params)
    useEffect(() => { navigate(to, { replace: true }) }, [to, navigate])
    return null
  }
}

/**
 * Where the CMS's screens used to be. The framework's demo app had its own
 * post list and editor at /posts and the API reference at /docs/headless;
 * Profile sat outside the admin. Links and bookmarks to them still arrive.
 * The rest of the old /docs pages belonged to the framework and are gone.
 */
const movedRoutes: Record<string, RouteDefinition> = {
  '/posts': redirectTo(() => '/admin/posts'),
  '/posts/new': redirectTo(() => '/admin/posts/new'),
  '/posts/:id/edit': redirectTo(({ id }) => `/admin/posts/${encodeURIComponent(id)}/edit`),
  '/docs/headless': redirectTo(() => '/admin/api-reference'),
  '/profile': redirectTo(() => '/admin/profile')
}

/**
 * Signing in is always reachable; signing *up* is not.
 *
 * With DISABLE_REGISTRATION the route goes, so the form cannot be reached by
 * typing the URL either. The server refuses the request regardless — see
 * AuthController.register — because a missing route is presentation and this
 * needs to be a control.
 */
const authRoutes: Record<string, RouteDefinition> = {
  '/login': { component: Auth, layout: AuthLayout, guest: true },
  // Getting back in, and getting in for the first time by invitation. Outside
  // both build flags on purpose: a closed site with no public pages still has
  // people who forget passwords, and an invitation is how a closed site adds
  // anyone. Only the request form is guest-only — a reset or an invitation
  // link may well be opened in a browser already signed in as someone else.
  '/forgot-password': { component: ForgotPassword, layout: AuthLayout, guest: true },
  '/reset-password/:token': { component: ResetPassword, layout: AuthLayout },
  '/invite/:token': { component: AcceptInvite, layout: AuthLayout },
  ...(__DISABLE_REGISTRATION__
    ? {}
    : { '/register': { component: Auth, layout: AuthLayout, guest: true } })
}

// No default `layout`: every admin screen draws its own AdminLayout, and the
// sign-in screens name AuthLayout below.
export default createClientApp({
  // Toasts are raised from sign-in and admin screens alike, and must survive
  // the navigation that often follows them ("Welcome back!", then /admin).
  provider: ToastProvider,
  // Where a guest-only route (sign-in) sends someone already signed in, and
  // where logout() lands — which, being behind the auth guard, is /login.
  homePath: '/admin',
  // Page changes cross-fade (View Transitions; core 0.10.1). Browsers
  // without it, and reduced motion, navigate as before. See styles.css.
  transitions: true,
  routes: {
    ...authRoutes,
    ...movedRoutes,

    // The app has no public pages. A public site is the server's: with the
    // theme feature on, `/` is rendered by its request.before listener and
    // never reaches this router. Otherwise `/` would 404 for someone who
    // simply opened the domain, so it is the dashboard — with or without
    // DISABLE_PUBLIC_SITE.
    //
    // `auth: true` and not `guest: true`, which is what this was first and was
    // wrong: the router sends a signed-in visitor away from a guest route by
    // navigating to its home path, so making that path itself a guest route
    // looped it against itself and rendered nothing. A blank page, only once
    // you were logged in.
    //
    // As an auth route it works from both sides — the same guard sends a
    // signed-out visitor to /login, and a signed-in one lands where they were
    // going anyway.
    '/': { component: AdminDashboard, auth: true },

    '/admin': { component: AdminDashboard, auth: true },
    '/admin/posts': { component: AdminPosts, auth: true },
    '/admin/content/:type': { component: AdminPosts, auth: true },
    '/admin/content-types': { component: AdminContentTypes, auth: true },
    '/admin/taxonomies': { component: AdminTaxonomies, auth: true },
    '/admin/posts/new': { component: AdminPostEditor, auth: true },
    '/admin/posts/:id/edit': { component: AdminPostEditor, auth: true },
    '/admin/pages': { component: AdminPages, auth: true },
    '/admin/pages/new': { component: AdminPostEditor, auth: true },
    '/admin/pages/:id/edit': { component: AdminPostEditor, auth: true },
    '/admin/categories': { component: AdminCategories, auth: true },
    '/admin/tags': { component: AdminTags, auth: true },
    '/admin/comments': { component: AdminComments, auth: true },
    '/admin/media': { component: AdminMedia, auth: true },
    '/admin/tokens': { component: AdminTokens, auth: true },
    '/admin/settings': { component: AdminSettings, auth: true },
    '/admin/navigation': { component: AdminNavigation, auth: true },
    '/admin/redirects': { component: AdminRedirects, auth: true },
    '/admin/snippets': { component: AdminSnippets, auth: true },
    '/admin/tools': { component: AdminTools, auth: true },
    '/admin/health': { component: AdminHealth, auth: true },
    '/admin/profile': { component: Profile, auth: true },
    '/admin/api-reference': { component: AdminApiReference, auth: true },
    ...Object.fromEntries(featurePages().map(([path, component]) => [path, { component, auth: true }])),
    '/admin/users': { component: AdminUsers, auth: true },
  }
})
