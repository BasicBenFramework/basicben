# Testing the CMS

Two layers: the unit and source tests (`npm test`), and an end-to-end smoke
test that installs the package the way a site does (`./scripts/smoke-test.sh`).
CI runs both.

## `npm test`

```bash
npm test
```

What it does:

1. `pretest` runs `npm run build:lib`: `tsc -p tsconfig.build.json` into
   `lib/`, then `scripts/copy-css.mjs` copies the stylesheets beside it.
2. From `site/`, it runs Node's own test runner over `tests/**/*.test.js` and
   each feature's `src/features/**/*.test.js`. There is no test framework to
   install: it is `node:test` and `node:assert`.

Why from `site/`, and why `lib/` first: the tests run as a site runs. They
import the CMS's TypeScript from `../src/**` directly (Node strips the types),
but `site/basicben.config.js` resolves `@basicbenframework/cms/config` through
the package, which is `lib/`. A stale `lib/` means a test reads yesterday's
config, so it is rebuilt every time.

Most tests use an in-memory SQLite database and need no setup. Many are source
checks — they read a file and assert on its text — for things a unit test
cannot see, such as a route's middleware order or the admin's stylesheet.

## One test file

Build `lib/` once, then point the runner at the file from `site/`:

```bash
npm run build:lib
cd site && node --test ../tests/api-reference.test.js
```

`--test-name-pattern="some name"` narrows it to matching tests. Rebuild `lib/`
again only when you change something the site loads through the package.

## The API reference

`/admin/api-reference` renders tables generated from the interfaces in
`src/models/PublicContent.ts` and the routes in `src/routes/api/v1.ts`, checked
in as `src/client/pages/admin/api-reference.ts`. After changing a response
shape or a `/api/v1` route, regenerate it and commit the result:

```bash
node scripts/generate-api-reference.js          # rewrite it
node scripts/generate-api-reference.js --check  # exit 1 if it is stale
```

`tests/api-reference.test.js` fails when the checked-in file differs from what
the generator produces, and the smoke test runs `--check` too.

## `./scripts/smoke-test.sh`

```bash
./scripts/smoke-test.sh                                  # every feature
SMOKE_FEATURES=analytics,members,theme ./scripts/smoke-test.sh
SMOKE_FEATURES=none ./scripts/smoke-test.sh              # the bare core
```

It packs the CMS as it would be published, installs it with the published
`@basicbenframework/core` into a copy of `site/` in a temporary directory,
typechecks it, builds it, boots the production server and makes real requests:
sign-up and sign-in, the admin's client routes, the content API, uploads, and
each enabled feature's checks. It catches what unit tests cannot — a file the
package does not ship, a server entry that cannot start, a client route that
404s in production.

It needs network access (core comes from npm). Options, all environment
variables:

- `SMOKE_CORE_TGZ` — a locally packed core tarball instead of the npm release
- `SMOKE_DATABASE_URL` — run against Postgres instead of SQLite
- `SMOKE_PORT` — the port to boot on (default 3987; parallel runs need ports
  at least two apart)

## Typechecking

```bash
npx tsc -p tsconfig.json
```

Checks `src/` and the tests' TypeScript imports without emitting anything.
`npm run build:lib` uses `tsconfig.build.json`, which emits `lib/`.
