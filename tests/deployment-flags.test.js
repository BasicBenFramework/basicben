/**
 * DISABLE_REGISTRATION and DISABLE_PUBLIC_SITE, checked against the source that
 * implements them.
 *
 * These are deployment switches, so the failure that matters is the quiet one:
 * a flag that hides a form while the endpoint behind it still accepts requests,
 * or a client that drops a route the server still advertises in a sitemap. Both
 * halves are asserted here.
 *
 * Registration's client half is a build-time constant, so it cannot be exercised by
 * calling anything — it is checked by reading the source, which is weaker than
 * a runtime test and stronger than nothing. The server half is real logic and
 * is tested as such.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(ROOT, path), 'utf-8')

describe('the flags reach both halves of the app', () => {
  test('one environment variable for registration, not one per side', () => {
    const vite = read('src/vite.ts')

    // Two names for one switch is how a site ends up hiding registration in
    // the UI while still accepting it over the API.
    assert.match(vite, /__DISABLE_REGISTRATION__:\s*JSON\.stringify\(process\.env\.DISABLE_REGISTRATION === 'true'\)/)
  })

  test('whether there is a public site is not compiled in: it is a setting', () => {
    // Headless is Settings → Public site, so the admin asks the server
    // (public_site in GET /api/site) rather than reading a build constant.
    assert.doesNotMatch(read('src/vite.ts'), /__DISABLE_PUBLIC_SITE__/)
    assert.doesNotMatch(read('vite-env.d.ts'), /__DISABLE_PUBLIC_SITE__/)
    assert.match(read('src/controllers/SettingsController.ts'), /public_site:/)
  })

  test('registration is declared for TypeScript', () => {
    assert.match(read('vite-env.d.ts'), /declare const __DISABLE_REGISTRATION__: boolean/)
  })

  test('both are documented, commented out so the default is the full app', () => {
    const env = read('site/.env.example')

    assert.match(env, /^# DISABLE_REGISTRATION=true$/m)
    assert.match(env, /^# DISABLE_PUBLIC_SITE=true$/m)
  })
})

describe('DISABLE_REGISTRATION', () => {
  const controller = read('src/controllers/AuthController.ts')

  test('is enforced in the controller, not only in the router', () => {
    // A route the UI does not link to is still a route, and a middleware
    // guard on the router would not know whether this is the first account.
    // DISABLE_REGISTRATION or the setting, through site/config.ts.
    assert.match(controller, /!registrationOpen\(\)/)
    assert.match(read('src/site/config.ts'), /configValue\('DISABLE_REGISTRATION'\) !== 'true'/)
    assert.match(controller, /Registration is closed/)
  })

  test('refuses with 403 rather than pretending the route is missing', () => {
    // 404 would be a lie an operator has to debug; 403 says the door is shut
    // deliberately.
    assert.match(controller, /Registration is closed'\s*\},\s*403/)
  })

  test('does not apply when no account exists yet', () => {
    // Otherwise a fresh deployment with the flag already set can never create
    // its own admin, and the flag locks the operator out of their own install.
    const guard = controller.match(/if \(!isFirstUser && !registrationOpen\(\)\)/)

    assert.ok(guard, 'the guard must exempt the first account')
  })

  test('refuses before looking the address up', () => {
    // Order is the point. Checking for a duplicate first would answer a
    // question the caller has no business asking: a taken address comes back
    // "already registered" while a free one comes back "closed", which turns
    // an endpoint that refuses everyone into a way to test which addresses
    // have accounts.
    const closed = controller.indexOf('Registration is closed')
    const lookup = controller.indexOf('User.findByEmail(email)')

    assert.ok(closed !== -1 && lookup !== -1)
    assert.ok(
      closed < lookup,
      'a closed registration must not double as an account-existence oracle'
    )
  })

  test('the client drops the route rather than hiding the form', () => {
    const app = read('src/routes/App.tsx')

    assert.match(app, /__DISABLE_REGISTRATION__/)
    assert.match(app, /'\/login': \{ component: Auth/, 'signing in must stay reachable')
  })

  test('nothing links to a route that will not exist', () => {
    for (const file of ['src/client/pages/Auth.tsx']) {
      const source = read(file)

      if (!source.includes("'/register'")) continue

      // useRegistrationOpen() folds in the build flag and the setting.
      assert.match(
        source,
        /registrationOpen && \(/,
        `${file} links to /register without guarding it`
      )
    }

    const hook = read('src/client/hooks/useRegistrationOpen.ts')
    assert.match(hook, /if \(__DISABLE_REGISTRATION__\) return false/)
    assert.match(hook, /registration_open !== false/)
  })
})

describe('DISABLE_PUBLIC_SITE', () => {
  test('the feed and sitemap are not registered at all', () => {
    const routes = read('src/routes/api/feed.ts')

    // Registering them and returning 404 from the controller would still
    // advertise them in a HEAD request and still cost a database call.
    assert.match(routes, /if \(publicSiteLocked\(\)\) return/)
    assert.match(read('src/site/public-site.ts'), /process\.env\.DISABLE_PUBLIC_SITE === 'true'/)
  })

  test('the content API is untouched by it', () => {
    const v1 = read('src/routes/api/v1.ts')

    // Serving a headless consumer is the entire reason to run in this mode.
    assert.doesNotMatch(v1, /DISABLE_PUBLIC_SITE/)
  })

  test('the app has no public pages left to drop', () => {
    // The framework's demo app (a marketing page, its docs, a client-side
    // blog) is gone; a public site is the theme feature's, rendered on the
    // server. So the flag no longer gates a block of routes.
    const app = read('src/routes/App.tsx')

    for (const route of ["'/feed'", "'/feed/:id'", "'/docs'"]) {
      assert.ok(!app.includes(route), `${route} is back`)
    }
    assert.doesNotMatch(app, /publicRoutes/)
  })

  test('the root path still resolves, so the domain is not a dead end', () => {
    // With the theme on, `/` is answered on the server (request.before) and
    // never reaches the app. Otherwise the app must lead somewhere.
    const app = read('src/routes/App.tsx')

    assert.match(app, /'\/': \{ component: AdminDashboard[^}]*auth: true/, '/ should lead somewhere rather than 404')
  })

  test('the root path is not a guest route', () => {
    // This shipped broken. The router sends a signed-in visitor away from a
    // guest route by navigating to its home path, so making that path a guest
    // route loops it against itself and renders null — a blank page, and only
    // once you are logged in, which is the worst time to find out.
    //
    // An auth route works from both sides: the same guard sends a signed-out
    // visitor to /login.
    const app = read('src/routes/App.tsx')
    const home = app.match(/homePath: '([^']+)'/)?.[1] ?? '/'

    for (const path of new Set(['/', home])) {
      const route = app.match(new RegExp(`'${path.replace(/\//g, '\\/')}': (\\{[^}]*\\})`))
      assert.ok(route, `${path} should be routed`)
      assert.doesNotMatch(route[1], /guest:\s*true/, `${path} must not be a guest route: guests are sent there`)
    }
  })

  test('the root path does not render the auth page', () => {
    // Auth infers which form to show from the path — `isLogin = path ===
    // '/login'` — so mounting it anywhere else shows the *register* form. At
    // '/' that meant a site with registration disabled greeted visitors with a
    // sign-up form that the API would then refuse.
    //
    // Two bugs from one mapping: this, and the guest-route loop above.
    const app = read('src/routes/App.tsx')
    const auth = read('src/client/pages/Auth.tsx')

    assert.match(auth, /const isLogin = path === '\/login'/,
      'if Auth stops inferring from the path, this test is measuring the wrong thing')

    for (const [, body] of app.matchAll(/'\/': (\{[^}]*\})/g)) {
      assert.doesNotMatch(body, /component: Auth\b/,
        "'/' must not mount Auth: it would render the register form, not sign-in")
    }
  })

  test('no route redirects to itself', () => {
    // The general form of the bug above. The router's guest guard always
    // navigates to '/', so any guest route mapped to '/' is a loop.
    const app = read('src/routes/App.tsx')

    for (const [, body] of app.matchAll(/'\/': (\{[^}]*\})/g)) {
      assert.doesNotMatch(body, /guest:\s*true/, "'/' is a guest route, which loops")
    }
  })

  test('the admin does not point at pages that were removed', () => {
    // "View site" is the easy one to miss: it is not a menu item, so it
    // survives every check aimed at the menu. It opens `/` as a real page
    // load, where the server decides what the public site is, and only when
    // there is one.
    for (const file of ['src/client/layouts/AdminLayout.tsx', 'src/client/pages/admin/Dashboard.tsx']) {
      const source = read(file)

      for (const dead of ["'/docs'", "'/feed'", "'/posts'"]) {
        assert.ok(!source.includes(dead), `${file} links to ${dead}, which is gone`)
      }
      assert.match(source, /public_site\?\.url/, `${file} offers the public site without asking the server where it is`)
    }
  })
})
