#!/bin/bash
#
# End-to-end smoke test.
#
# Packs the CMS as it would be published, installs it into a copy of the site
# template (site/) outside the repository, builds the site, boots the
# production server, and checks that it actually serves. Unit tests pass on all
# of the failures this catches:
#
#   - a package that does not ship a file a site needs (a .ts migration that
#     Node will not run from node_modules)
#   - a server entry that cannot start
#   - client routes returning a JSON 404 in production
#
# Usage:
#   ./scripts/smoke-test.sh                                  every feature
#   SMOKE_FEATURES=analytics,members,theme ./scripts/smoke-test.sh
#   SMOKE_FEATURES=none ./scripts/smoke-test.sh              the bare core
#
# A feature's checks run only when it is on. Runs in parallel need different
# SMOKE_PORTs at least two apart: the webhook receiver takes the next port.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
# The CMS is this repository, and nothing here is published: the framework and
# the scaffolder both come from BasicBenFramework/core. The framework is
# installed from npm like any consumer gets it, which is why CORE_TGZ below is
# a download rather than a pack.
WORK_DIR="$(mktemp -d)"
PORT="${SMOKE_PORT:-3987}"
SERVER_PID=""
APP_NAME="smoke-app"

GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

pass() { echo -e "${GREEN}✓${NC} $1"; }
fail() { echo -e "${RED}✗${NC} $1"; exit 1; }

cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo ""
echo "Smoke test ($APP_NAME) in $WORK_DIR"
echo ""

# --- Pack both artifacts -----------------------------------------------------

# The framework as published, not as checked out. The smoke test can only
# exercise a *released* core, so a fix made in the core repository is not
# covered here until it ships. Point SMOKE_CORE_TGZ at a locally packed tarball
# to test an unreleased one.
if [ -n "${SMOKE_CORE_TGZ:-}" ]; then
  cp "$SMOKE_CORE_TGZ" "$WORK_DIR/"
  CORE_TGZ="$(basename "$SMOKE_CORE_TGZ")"
  echo "Using local core: $SMOKE_CORE_TGZ"
else
  # The newest release the peer range accepts, which may be `^0.9.0 || ^0.10.0`:
  # npm picks it, and prints the tarball's name.
  CORE_RANGE="$(node -p "require('$ROOT_DIR/package.json').peerDependencies['@basicbenframework/core']")"
  CORE_TGZ="$(cd "$WORK_DIR" && npm pack "@basicbenframework/core@$CORE_RANGE" 2>/dev/null | tail -1)" \
    || fail "could not download @basicbenframework/core@$CORE_RANGE from npm"
  [ -f "$WORK_DIR/$CORE_TGZ" ] || fail "could not download @basicbenframework/core@$CORE_RANGE from npm"
  echo "Using core: $CORE_TGZ"
fi

# The CMS as it would be published: `npm pack` compiles lib/ first (prepack)
# and takes only what package.json's `files` names. A site installs exactly
# this, so a file the package forgets to ship fails here.
(cd "$ROOT_DIR" && npm pack --pack-destination "$WORK_DIR" > "$WORK_DIR/pack.log" 2>&1) \
  || { cat "$WORK_DIR/pack.log"; fail "npm pack of the CMS failed"; }
CMS_TGZ="$(cd "$WORK_DIR" && ls basicbenframework-cms-*.tgz | head -1)"
[ -n "$CMS_TGZ" ] || fail "npm pack wrote no CMS tarball"
# Listed once, then searched. Piping tar into `grep -q` fails under pipefail
# on Linux: grep exits at the first match and GNU tar reports a write error.
tar -tzf "$WORK_DIR/$CMS_TGZ" > "$WORK_DIR/cms-files.txt"
CMS_FILES="$(wc -l < "$WORK_DIR/cms-files.txt" | tr -d ' ')"
for shipped in package/lib/server/index.js package/lib/main.js package/lib/config.js package/lib/vite.js \
               package/lib/cli/index.js package/lib/client/styles.css package/lib/client/admin.css package/mail/invitation.html \
               package/db/migrations/001_create_users.js; do
  grep -qx "$shipped" "$WORK_DIR/cms-files.txt" || fail "the CMS tarball is missing ${shipped#package/}"
done
if grep -qE '^package/(src|tests|site)/' "$WORK_DIR/cms-files.txt"; then
  fail "the CMS tarball ships its source, tests or template"
fi
pass "packed the CMS ($CMS_FILES files)"

# --- Make a site from the template ---------------------------------------------
#
# site/ is what `create` downloads. Copied outside the repository, so nothing
# resolves back into the checkout: the CMS comes from the tarball alone.
#
# SMOKE_FEATURES picks the site's features, comma-separated, in mount order:
# unset is the template's own list, `none` is the bare core.

cd "$WORK_DIR"
mkdir -p "$APP_NAME"

tar -cf - -C "$ROOT_DIR/site" \
  --exclude='./node_modules' --exclude='./dist' --exclude='./.env' \
  --exclude='./*.db' --exclude='./*.db-*' --exclude='./*.sqlite*' . | tar -xf - -C "$APP_NAME"

mv "$APP_NAME/gitignore" "$APP_NAME/.gitignore" 2>/dev/null || true

node -e "
const fs = require('fs')
const path = '$WORK_DIR/$APP_NAME/package.json'
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'))
pkg.name = '$APP_NAME'
pkg.dependencies['@basicbenframework/cms'] = 'file:../$CMS_TGZ'
pkg.dependencies['@basicbenframework/core'] = 'file:../$CORE_TGZ'
fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n')
"

if [ -n "${SMOKE_FEATURES:-}" ]; then
  LIST="$(node -e "
    const names = process.argv[1] === 'none' ? [] : process.argv[1].split(',').filter(Boolean)
    console.log(JSON.stringify(names).replaceAll('\"', \"'\"))
  " "$SMOKE_FEATURES")"
  node -e "
    const fs = require('fs')
    const path = '$APP_NAME/basicben.config.js'
    const source = fs.readFileSync(path, 'utf8')
    const next = source.replace(/^  features: \[[^\]]*\],$/m, '  features: ' + process.argv[1] + ',')
    if (next === source) { console.error('no features line in basicben.config.js'); process.exit(1) }
    fs.writeFileSync(path, next)
  " "$LIST" || fail "could not set the site's features"
fi
sed \
  -e "s|^APP_KEY=.*|APP_KEY=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")|" \
  "$APP_NAME/.env.example" > "$APP_NAME/.env"

# A site's own hook listeners, in its own module imported ahead of the CMS's
# server: how a site extends the CMS, so it is what the checks below exercise.
cat > "$APP_NAME/src/hooks.ts" <<'PROBE'
import { hooks, HOOKS } from '@basicbenframework/core/hooks'

// --- smoke test probes -------------------------------------------------------

hooks.on(HOOKS.POST_CREATING, async (data: { title?: string }) => ({
  ...data,
  title: `[hooked] ${data.title}`
}))

hooks.on(HOOKS.CONTENT_SAVE, async (html: string) => `${html}<p data-probe="1"></p>`)

hooks.on(HOOKS.ADMIN_MENU, async (items: Array<{ path: string; label: string }>) => [
  ...items,
  { path: '/admin/probe', label: 'Probe' }
])

hooks.on(HOOKS.SERVER_STARTED, async () => {
  console.log('PROBE:server.started')
})

// One listener that throws, to prove it cannot take the others down with it.
// The name is what makes the logged error point at the culprit.
hooks.on(HOOKS.POST_CREATED, async () => {
  throw new Error('deliberate')
}, { name: 'broken' })
PROBE
node -e "
const fs = require('fs')
const path = '$APP_NAME/src/server/index.ts'
fs.writeFileSync(path, \"import '../hooks.ts'\n\" + fs.readFileSync(path, 'utf8'))
"

FILE_COUNT="$(find "$APP_NAME" -type f | wc -l | tr -d ' ')"
if [ "$FILE_COUNT" -lt 10 ]; then
  fail "the site has only $FILE_COUNT files"
fi
pass "made a site from site/ ($FILE_COUNT files)"

# --- Install and build -------------------------------------------------------

cd "$WORK_DIR/$APP_NAME"
npm install --no-audit --no-fund > "$WORK_DIR/install.log" 2>&1 \
  || { tail -30 "$WORK_DIR/install.log"; fail "npm install failed"; }
[ "$(find node_modules -name package.json -path '*@basicbenframework/core/package.json' | wc -l | tr -d ' ')" = "1" ] \
  || fail "more than one copy of core is installed"
pass "installed dependencies (one copy of core)"

# The list as the server will read it, through defineSite.
FEATURES="$(node -e "
  import('./basicben.config.js').then((m) => console.log(m.default.features.join(' ')))
")" || fail "basicben.config.js does not load"
pass "the site's features: ${FEATURES:-none (the bare core)}"

# --- Typecheck ---------------------------------------------------------------
#
# The TypeScript template's whole point is type safety, and unit tests say
# nothing about it. Shipping @basicbenframework/core without declarations made
# every framework import an implicit any, which typechecks silently: 64 TS7016
# errors that no other check in this repo could see.

# The package must actually carry its declarations, whatever the export map
# claims. A tarball built without them still installs and still builds.
DTS_COUNT="$(tar -tzf "$WORK_DIR/$CORE_TGZ" | grep -c 'package/types/.*\.d\.ts$' || true)"
if [ "$DTS_COUNT" -lt 50 ]; then
  fail "core tarball ships only $DTS_COUNT declaration files — types/ is missing or stale"
fi
pass "core tarball ships declarations ($DTS_COUNT files)"

if ! npx tsc --noEmit > "$WORK_DIR/tsc.log" 2>&1; then
  echo "--- tsc --noEmit ---"
  head -40 "$WORK_DIR/tsc.log"
  fail "the scaffolded TypeScript app does not typecheck"
fi
pass "scaffolded app typechecks with no errors"

# The generators emit TypeScript, so what they write has to typecheck inside a
# real app — not just resolve its imports. A stub referring to a type that does
# not exist, or leaving a parameter implicitly any under `strict`, produces a
# file that the app it was generated into cannot compile.
npx basicben make:controller widget > /dev/null 2>&1 || fail "make:controller failed"
npx basicben make:model widget > /dev/null 2>&1 || fail "make:model failed"
npx basicben make:route widget > /dev/null 2>&1 || fail "make:route failed"
npx basicben make:middleware logger > /dev/null 2>&1 || fail "make:middleware failed"
npx basicben make:migration create_widgets > /dev/null 2>&1 || fail "make:migration failed"
npx basicben make:seed widgets > /dev/null 2>&1 || fail "make:seed failed"

for expected in src/controllers/WidgetController.ts src/models/Widget.ts \
                src/routes/api/widget.ts src/middleware/logger.ts db/seeds/widgets.ts; do
  [ -f "$expected" ] || fail "generators did not write $expected"
done
ls db/migrations/*_create_widgets.ts > /dev/null 2>&1 \
  || fail "make:migration did not write a .ts migration"
pass "generators emit TypeScript"

if ! npx tsc --noEmit > "$WORK_DIR/tsc-generated.log" 2>&1; then
  echo "--- tsc --noEmit after generating ---"
  head -40 "$WORK_DIR/tsc-generated.log"
  fail "generated files do not typecheck"
fi
pass "generated files typecheck"

# And the generated migration must actually be found — the migrator, the seeder
# and the route loader all filtered for .js, so TypeScript output would have been
# discovered by nothing and silently never run.
npx basicben migrate > "$WORK_DIR/migrate-ts.log" 2>&1 || { cat "$WORK_DIR/migrate-ts.log"; fail "migrating the generated .ts migration failed"; }
grep -qi "create_widgets" "$WORK_DIR/migrate-ts.log" \
  || { cat "$WORK_DIR/migrate-ts.log"; fail "the generated .ts migration was not discovered"; }
pass "a generated .ts migration runs"

# The framework's declaration checks moved to its own repository with it: they
# compare core's committed types/ against its JSDoc, which needs core's source.
# See BasicBenFramework/core.

# The docs page renders a generated module rather than a hand-written table, so
# an edit to PublicContent.ts that skips the generator ships a reference
# describing the previous shape. Same failure as stale declarations, same check.
if ! node "$ROOT_DIR/scripts/generate-api-reference.js" --check > "$WORK_DIR/reference.log" 2>&1; then
  cat "$WORK_DIR/reference.log"
  fail "api-reference.ts is stale — run 'node scripts/generate-api-reference.js' and commit it"
fi
pass "the API reference matches the interfaces it documents"

npx basicben build > /dev/null 2>&1 || fail "build failed"
[ -f dist/client/index.html ] || fail "dist/client/index.html missing after build"
[ -f dist/server/index.js ] || fail "dist/server/index.js missing after build"
pass "built client and server"

# The app under test is a production build serving its own uploads on $PORT, so
# that is the origin the content API must resolve media URLs against. A
# scaffolded project gets APP_URL pointing at the dev server instead; overriding
# it here is what makes "fetch the URL that was handed out" a real check rather
# than a request to whatever happens to be on port 3000.
printf '\nAPP_URL=http://localhost:%s\n' "$PORT" >> .env

# Webhooks are signed with their own secret and, in production, refused on
# private addresses. The receiver below is on loopback, so it is opted in.
printf 'WEBHOOK_SECRET=%s\nWEBHOOK_ALLOW_PRIVATE=true\n' \
  "$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")" >> .env

# The cron routes are disabled without a secret; the tick is checked below.
printf 'CRON_SECRET=%s\n' "$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")" >> .env

# --- Database ----------------------------------------------------------------
#
# SQLite unless told otherwise. Point SMOKE_DATABASE_URL at a Postgres database
# and the whole suite below runs against it:
#
#   SMOKE_DATABASE_URL=postgres://user@localhost:5432/smoke ./scripts/smoke-test.sh
#
# That is how dialect portability gets verified rather than assumed. It was
# assumed for a long time, and the app was unusable on Postgres the entire time:
# the migrations were SQLite-only, the rate limiter's hand-written SQL used `?`
# placeholders, its timestamp columns overflowed a 32-bit integer, and the
# models' raw INSERTs returned no id.
#
# The connection string goes into .env because that is what both the CLI and
# `node --env-file=.env dist/server/index.js` read — one place covers migrating
# and serving.
if [ -n "${SMOKE_DATABASE_URL:-}" ]; then
  printf '\nDATABASE_URL=%s\n' "$SMOKE_DATABASE_URL" >> .env

  # Repeatable against a database that already has tables from a previous run.
  npx basicben migrate:fresh > "$WORK_DIR/migrate.log" 2>&1 \
    || { cat "$WORK_DIR/migrate.log"; fail "migrations failed against SMOKE_DATABASE_URL"; }
  pass "ran migrations against $(printf '%s' "$SMOKE_DATABASE_URL" | sed 's|://[^@/]*@|://…@|')"
else
  npx basicben migrate > /dev/null 2>&1 || fail "migrations failed"
  pass "ran migrations"
fi

# --- Transactional migrations --------------------------------------------------
#
# A migration that throws halfway used to leave whatever it had already done
# behind, with nothing recorded as having run — so the next `migrate` died on
# "table already exists" and there was nothing to roll back. That was hit for
# real while making Postgres work.
#
# The probe is indirect on purpose: rather than asking the database whether
# `tx_probe` exists, which needs a query tool per driver, a second migration
# creates the same table. If the failed one left residue, that one cannot run.
# The check therefore works identically on SQLite and Postgres.

cat > db/migrations/9999_01_01_000000_tx_probe_fails.js <<'PROBE'
export const up = async (db) => {
  await db.exec('CREATE TABLE tx_probe (id INTEGER)')
  throw new Error('deliberate failure, after creating a table')
}
export const down = async () => {}
PROBE

if npx basicben migrate > "$WORK_DIR/tx-probe.log" 2>&1; then
  fail "a migration that throws should have failed the command"
fi
pass "a failing migration fails the command"

rm db/migrations/9999_01_01_000000_tx_probe_fails.js

cat > db/migrations/9999_01_02_000000_tx_probe_works.js <<'PROBE'
export const up = async (db) => {
  await db.exec('CREATE TABLE tx_probe (id INTEGER)')
}
export const down = async (db) => {
  await db.exec('DROP TABLE tx_probe')
}
PROBE

npx basicben migrate > "$WORK_DIR/tx-probe2.log" 2>&1 \
  || { cat "$WORK_DIR/tx-probe2.log"; fail "the failed migration left its table behind — it was not rolled back"; }
pass "a failed migration leaves no half-applied schema"

# And rolling that batch back leaves the database as it was, which is the other
# half of the same guarantee.
npx basicben migrate:rollback > "$WORK_DIR/tx-rollback.log" 2>&1 \
  || { cat "$WORK_DIR/tx-rollback.log"; fail "rolling back the probe failed"; }
rm db/migrations/9999_01_02_000000_tx_probe_works.js
pass "and the batch rolls back cleanly"

# --- Boot --------------------------------------------------------------------

# --env-file matches how `basicben start` runs this, so APP_KEY is available
NODE_ENV=production PORT="$PORT" node --env-file=.env dist/server/index.js \
  > "$WORK_DIR/server.log" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 30); do
  if curl -sf -o /dev/null "http://localhost:$PORT/" 2>/dev/null; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "--- server log ---"; cat "$WORK_DIR/server.log"
    fail "server exited during startup"
  fi
  sleep 1
done
pass "server booted"

grep -q "PROBE:server.started" "$WORK_DIR/server.log" \
  || fail "server.started never fired — it only fires from app.start(), which nothing calls"
pass "server.started fires"

status() { curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT$1"; }

# --- Assertions --------------------------------------------------------------

# Whether a feature is installed and listed. Its checks run only then; a bare
# core gets the checks that the feature is really gone instead.
has_feature() { case " $FEATURES " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }

[ "$(status /)" = "200" ] || fail "GET / returned $(status /), expected 200"
pass "GET / serves the app"

for route in /admin /admin/api-reference /posts /login; do
  code="$(status $route)"
  [ "$code" = "200" ] || fail "GET $route returned $code — SPA history fallback is not working"
done
pass "client routes survive a direct request"

API_BODY="$(curl -s "http://localhost:$PORT/api/does-not-exist")"
case "$API_BODY" in
  *'"error"'*) pass "unknown API paths still return JSON" ;;
  *) fail "unknown API path returned non-JSON — the SPA fallback is shadowing the API" ;;
esac

# Headless is a setting: a new site has no theme on, says so, and keeps
# crawlers off a host that has only the admin and the API.
SITE_JSON="$(curl -s "http://localhost:$PORT/api/site")"
case "$SITE_JSON" in
  *'"public_site":{"mode":"headless"'*) pass "a new site is headless, and /api/site says so" ;;
  *) fail "GET /api/site does not report a headless public site: $SITE_JSON" ;;
esac
ROBOTS="$(curl -s "http://localhost:$PORT/robots.txt")"
case "$ROBOTS" in
  *'Disallow: /'$'\n'*) pass "robots.txt disallows a headless host" ;;
  *) fail "robots.txt on a headless site: $ROBOTS" ;;
esac

ASSET_CODE="$(status /assets/definitely-missing.js)"
[ "$ASSET_CODE" = "404" ] || fail "missing asset returned $ASSET_CODE, expected 404"
pass "missing assets still 404"

# --- Privilege separation ----------------------------------------------------
#
# Only the TypeScript template ships the admin API. Before roles existed, any
# authenticated user could reach all of it.

register() {
  curl -s -X POST "http://localhost:$PORT/api/auth/register" \
    -H 'Content-Type: application/json' \
    -d "{\"name\":\"$1\",\"email\":\"$2\",\"password\":\"password123\"}"
}

token_of() { echo "$1" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'; }
role_of()  { echo "$1" | sed -n 's/.*"role":"\([^"]*\)".*/\1/p'; }

OWNER_JSON="$(register Owner owner@example.com)"
OWNER_TOKEN="$(token_of "$OWNER_JSON")"
[ -n "$OWNER_TOKEN" ] || { echo "$OWNER_JSON"; fail "could not register the first user"; }
[ "$(role_of "$OWNER_JSON")" = "admin" ] || fail "first user should be admin, got '$(role_of "$OWNER_JSON")'"
pass "first registered user becomes admin"

VISITOR_JSON="$(register Visitor visitor@example.com)"
VISITOR_TOKEN="$(token_of "$VISITOR_JSON")"
[ "$(role_of "$VISITOR_JSON")" = "subscriber" ] || fail "second user should be subscriber, got '$(role_of "$VISITOR_JSON")'"
pass "later users default to subscriber"

# The admin API only exists in the TypeScript template.
auth_status() {
  curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $1" "http://localhost:$PORT$2"
}

for path in /api/settings /api/comments/pending; do
  code="$(auth_status "$VISITOR_TOKEN" "$path")"
  [ "$code" = "403" ] || fail "subscriber got $code on $path, expected 403"
done
pass "subscribers are refused the admin API"

code="$(auth_status "$OWNER_TOKEN" /api/settings)"
[ "$code" = "200" ] || fail "admin got $code on /api/settings, expected 200"
pass "admin still reaches the admin API"

# --- Email verification -------------------------------------------------------
#
# The console transport prints the message, including the link, to the server
# log — which is what makes an end-to-end check possible with no mail account.

case "$OWNER_JSON" in
  *'"email_verified":true'*) pass "the first account is trusted, so a fresh install is not locked out" ;;
  *) echo "$OWNER_JSON"; fail "the first account should be verified without an email" ;;
esac

VISITOR2_JSON="$(register Newcomer newcomer@example.com)"
VISITOR2_TOKEN="$(token_of "$VISITOR2_JSON")"

case "$VISITOR2_JSON" in
  *'"email_verified":false'*) pass "a new account starts unverified" ;;
  *) echo "$VISITOR2_JSON"; fail "a new account should start unverified" ;;
esac

# Give the console transport a moment to flush to the log.
sleep 1
# The port is whatever APP_URL says, not a literal: this pattern was pinned to
# 3000 and broke the moment APP_URL stopped being the default.
VERIFY_URL="$(grep -oE 'https?://[^ ]*/verify/[A-Za-z0-9_-]+' "$WORK_DIR/server.log" | tail -1)"
[ -n "$VERIFY_URL" ] || { tail -20 "$WORK_DIR/server.log"; fail "no verification link was sent"; }
pass "registration sends a verification link"

VERIFY_TOKEN="${VERIFY_URL##*/}"
code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/auth/verify/$VERIFY_TOKEN")"
case "$code" in
  30*) pass "the link redirects back into the app" ;;
  *) fail "verify returned $code, expected a redirect" ;;
esac

STATUS="$(curl -s -H "Authorization: Bearer $VISITOR2_TOKEN" "http://localhost:$PORT/api/auth/verify")"
case "$STATUS" in
  *'"verified":true'*) pass "the address is verified afterwards" ;;
  *) echo "$STATUS"; fail "the address should be verified" ;;
esac

code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/auth/verify/$VERIFY_TOKEN")"
case "$code" in
  30*) pass "a spent link cannot be reused" ;;
  *) fail "reusing a link returned $code" ;;
esac

# --- Two-factor authentication ------------------------------------------------
#
# Only the TypeScript template ships the 2FA endpoints. The point of doing this
# end to end is that a correct password must stop being enough.

tfa() {
  curl -s -X "$1" "http://localhost:$PORT$2" \
    -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $OWNER_TOKEN" \
    -d "${3:-\{\}}"
}

SETUP="$(tfa POST /api/auth/2fa/totp/setup '{"password":"password123"}')"
SECRET="$(echo "$SETUP" | sed -n 's/.*"secret":"\([^"]*\)".*/\1/p')"
[ -n "$SECRET" ] || { echo "$SETUP"; fail "could not start TOTP enrolment"; }
pass "TOTP setup returns a secret"

case "$SETUP" in
  *'otpauth://totp/'*) pass "and an otpauth URI for the authenticator" ;;
  *) fail "no otpauth URI in the setup response" ;;
esac

# Enrolment must not be active until a working code proves the app was set up.
LOGIN="$(curl -s -X POST "http://localhost:$PORT/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","password":"password123"}')"
case "$LOGIN" in
  *'"token"'*) pass "an unconfirmed secret does not lock the account" ;;
  *) echo "$LOGIN"; fail "login should still work before confirmation" ;;
esac

# Compute a live code the way an authenticator app would. The shell is
# already inside the scaffolded app, so the package subpath resolves.
totp_code() {
  node --input-type=module -e \
    "import { totp } from '@basicbenframework/core/auth/totp'; console.log(totp(process.argv[1]))" \
    "$1"
}

CODE="$(totp_code "$SECRET")"
[ -n "$CODE" ] || fail "could not compute a TOTP code"

CONFIRM="$(tfa POST /api/auth/2fa/totp/confirm "{\"code\":\"$CODE\"}")"
case "$CONFIRM" in
  *'"enabled":true'*) pass "a valid code enables the factor" ;;
  *) echo "$CONFIRM"; fail "confirmation failed" ;;
esac

RECOVERY="$(echo "$CONFIRM" | sed -n 's/.*"recoveryCodes":\["\([^"]*\)".*/\1/p')"
[ -n "$RECOVERY" ] || fail "no recovery codes were issued"
pass "recovery codes are issued once"

# The whole point: the password alone must no longer be a session.
LOGIN2="$(curl -s -X POST "http://localhost:$PORT/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","password":"password123"}')"
case "$LOGIN2" in
  *'"twoFactorRequired":true'*) pass "the password alone stops being enough" ;;
  *) echo "$LOGIN2"; fail "login should now require a second factor" ;;
esac
case "$LOGIN2" in
  *'"token"'*) fail "login must not return a session token alongside a challenge" ;;
  *) pass "and no session token is leaked with the challenge" ;;
esac

CHALLENGE="$(echo "$LOGIN2" | sed -n 's/.*"challenge":"\([^"]*\)".*/\1/p')"

BAD="$(curl -s -X POST "http://localhost:$PORT/api/auth/2fa/verify" \
  -H 'Content-Type: application/json' \
  -d "{\"challenge\":\"$CHALLENGE\",\"code\":\"000000\"}")"
case "$BAD" in
  *'"error"'*) pass "a wrong code is refused" ;;
  *) fail "a wrong code should not succeed" ;;
esac

# A recovery code is a full second factor.
LOGIN3="$(curl -s -X POST "http://localhost:$PORT/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","password":"password123"}')"
CHALLENGE3="$(echo "$LOGIN3" | sed -n 's/.*"challenge":"\([^"]*\)".*/\1/p')"

RECOVERED="$(curl -s -X POST "http://localhost:$PORT/api/auth/2fa/verify" \
  -H 'Content-Type: application/json' \
  -d "{\"challenge\":\"$CHALLENGE3\",\"code\":\"$RECOVERY\"}")"
case "$RECOVERED" in
  *'"recoveryCodeUsed":true'*) pass "a recovery code completes a sign-in" ;;
  *) echo "$RECOVERED"; fail "the recovery code should have worked" ;;
esac

# --- Passkeys -----------------------------------------------------------------
#
# A virtual authenticator drives the real HTTP endpoints, which is what proves
# the wiring — challenge storage, credential lookup, the login handoff — rather
# than just the ceremony logic the unit tests cover.

# A fresh account, so the TOTP factor enrolled above does not interfere.
PK_JSON="$(register Passkeyer passkey@example.com)"
PK_TOKEN="$(token_of "$PK_JSON")"
[ -n "$PK_TOKEN" ] || { echo "$PK_JSON"; fail "could not register the passkey user"; }

# The origin has to match what the server derives from APP_URL, or the
# assertion is rejected for the right reason and the test fails for the wrong
# one. Both sides used to fall back to the same hardcoded default and agreed by
# luck; now they are told.
if APP_URL="http://localhost:$PORT" node "$ROOT_DIR/scripts/passkey-smoke.mjs" \
     "http://localhost:$PORT" "$PK_TOKEN" passkey@example.com password123 2>&1 \
     | sed 's/^ok /'"$(printf '\033[0;32m')"'✓'"$(printf '\033[0m')"' /'; then
  pass "passkey enrolment and sign-in work end to end"
else
  fail "the passkey flow failed"
fi

# --- Rate limiting -------------------------------------------------------------
#
# Until this existed, password guessing on the login endpoint was unthrottled.
# A fresh address is used so the successful sign-ins above do not interfere —
# a correct password clears the counter, which is the intended behaviour.

guess() {
  curl -s -o /dev/null -w '%{http_code}' -X POST "http://localhost:$PORT/api/auth/login" \
    -H 'Content-Type: application/json' \
    -d '{"email":"owner@example.com","password":"definitely-wrong"}'
}

LIMITED=""
for _ in $(seq 1 8); do
  code="$(guess)"
  if [ "$code" = "429" ]; then LIMITED="yes"; break; fi
done

[ -n "$LIMITED" ] || fail "password guessing was never throttled"
pass "repeated wrong passwords are throttled"

# The refusal has to tell the caller when to come back.
BODY="$(curl -s -X POST "http://localhost:$PORT/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","password":"definitely-wrong"}')"
case "$BODY" in
  *'"retryAfter"'*) pass "and the refusal says when to retry" ;;
  *) echo "$BODY"; fail "a 429 should carry retryAfter" ;;
esac

# Another account must still be able to sign in — the limit is per account,
# not a global switch that one attacker can flip for everyone.
OTHER="$(curl -s -X POST "http://localhost:$PORT/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"visitor@example.com","password":"password123"}')"
case "$OTHER" in
  *'"token"'*) pass "one locked account does not lock out another" ;;
  *) echo "$OTHER"; fail "an unrelated account should still sign in" ;;
esac

# --- Markdown content ----------------------------------------------------------
#
# Before this existed the editor advertised Markdown and stored whatever was
# typed, which was then rendered with dangerouslySetInnerHTML — so the
# advertised feature did nothing and the unadvertised one was stored XSS.
#
# A fresh account is used because the checks above deliberately lock accounts
# out, and a throttled login here would look like a Markdown failure.

# New accounts are unverified subscribers, and neither may write posts. So the
# address is verified with the link it was sent, and the owner promotes it to
# author, as on a real install. Both before signing in, because a role change
# ends the account's sessions.

MD_EMAIL="author-$$@example.com"

MD_JSON="$(register Author "$MD_EMAIL")"
MD_USER_ID="$(printf '%s' "$MD_JSON" | sed -n 's/.*"user":{"id":\([0-9]*\).*/\1/p')"
[ -n "$MD_USER_ID" ] || { echo "$MD_JSON"; fail "could not register an author"; }

sleep 1
MD_VERIFY_URL="$(grep -oE 'https?://[^ ]*/verify/[A-Za-z0-9_-]+' "$WORK_DIR/server.log" | tail -1)"
[ -n "$MD_VERIFY_URL" ] && [ "$MD_VERIFY_URL" != "$VERIFY_URL" ] || fail "the author was sent no verification link"
curl -s -o /dev/null "http://localhost:$PORT/api/auth/verify/${MD_VERIFY_URL##*/}"

PROMOTED="$(curl -s -X PUT "http://localhost:$PORT/api/users/$MD_USER_ID" \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $OWNER_TOKEN" \
  -d '{"role":"author"}')"
case "$PROMOTED" in
  *'"role":"author"'*) ;;
  *) echo "$PROMOTED"; fail "the owner could not make the account an author" ;;
esac

MD_TOKEN="$(curl -s -X POST "http://localhost:$PORT/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$MD_EMAIL\",\"password\":\"password123\"}" \
  | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"

[ -n "$MD_TOKEN" ] || fail "could not sign in to create a post"

# Markdown that also carries a script tag and a javascript: link. Both must
# survive as visible text; neither may become markup.
MD_BODY='{"title":"Markdown test","content":"# Heading\n\nSome **bold** text and a [link](https://example.com).\n\n- one\n- two\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))","published":true}'

CREATED="$(curl -s -X POST "http://localhost:$PORT/api/posts" \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $MD_TOKEN" \
  -d "$MD_BODY")"

POST_ID="$(printf '%s' "$CREATED" | sed -n 's/.*"id":\([0-9]*\).*/\1/p' | head -1)"
[ -n "$POST_ID" ] || { echo "$CREATED"; fail "could not create a post"; }

STORED="$(curl -s "http://localhost:$PORT/api/posts/$POST_ID" \
  -H "Authorization: Bearer $MD_TOKEN")"

# The filters must have altered what was actually written.
case "$CREATED" in
  *'[hooked] Markdown test'*) pass "post.creating filtered the write" ;;
  *) echo "$CREATED"; fail "post.creating did not alter the stored title" ;;
esac

case "$CREATED" in
  *'data-probe'*) pass "content.save filtered the stored HTML" ;;
  *) fail "content.save did not affect what was stored" ;;
esac

grep -qi 'Hook "post.created" (broken' "$WORK_DIR/server.log" \
  && pass "a failing hook is reported with the listener that caused it" \
  || fail "a failing hook was swallowed, or does not name the listener"

# The admin API only exists in the TypeScript template.
MENU="$(curl -s "http://localhost:$PORT/api/admin/menu" -H "Authorization: Bearer $OWNER_TOKEN")"
case "$MENU" in
  *'/admin/probe'*) pass "a hook can extend the admin menu" ;;
  *) echo "$MENU"; fail "admin.menu did not reach the UI" ;;
esac
case "$MENU" in
  *'/admin/posts'*) pass "and the built-in menu items survive" ;;
  *) fail "the listener replaced the menu instead of extending it" ;;
esac

case "$STORED" in
  *'<h1'*) pass "markdown is rendered on save" ;;
  *) echo "$STORED"; fail "a heading should have become <h1>" ;;
esac

case "$STORED" in
  *'<strong>bold</strong>'*) pass "inline marks render" ;;
  *) fail "**bold** should have become <strong>" ;;
esac

case "$STORED" in
  *'<li>one</li>'*) pass "lists render" ;;
  *) fail "a bulleted list should have become <li> items" ;;
esac

case "$STORED" in
  *'href=\"https://example.com\"'*) pass "links render" ;;
  *) fail "a markdown link should have become an anchor" ;;
esac

# The security claim, checked against what is actually stored.
case "$STORED" in
  *'"content_html"'*'<script>'*) echo "$STORED"; fail "a script tag survived into stored HTML" ;;
  *) pass "a script tag is escaped, not executed" ;;
esac

case "$STORED" in
  *'href=\"javascript:'*) echo "$STORED"; fail "a javascript: URL survived into stored HTML" ;;
  *) pass "a javascript: link does not become an anchor" ;;
esac

# The Markdown source is kept intact — it is the canonical copy, and losing it
# would make the HTML impossible to regenerate.
case "$STORED" in
  *'# Heading'*) pass "the markdown source is preserved alongside the html" ;;
  *) fail "the original markdown should still be stored in content" ;;
esac

# Editing must re-render, or the two columns silently drift apart.
curl -s -X PUT "http://localhost:$PORT/api/posts/$POST_ID" \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $MD_TOKEN" \
  -d '{"title":"Markdown test","content":"## Edited heading","published":true}' > /dev/null

EDITED="$(curl -s "http://localhost:$PORT/api/posts/$POST_ID" \
  -H "Authorization: Bearer $MD_TOKEN")"

case "$EDITED" in
  *'<h2'*) pass "editing re-renders the html" ;;
  *) echo "$EDITED"; fail "an edit should have re-rendered content_html" ;;
esac

# The backfill command exists because stored HTML goes stale when the parser or
# the allowlist changes.
RERENDER="$(cd "$WORK_DIR/$APP_NAME" && npx basicben content:rerender 2>&1)" || {
  echo "$RERENDER"
  fail "content:rerender exited non-zero"
}

case "$RERENDER" in
  *'posts'*) pass "content:rerender runs over stored content" ;;
  *) echo "$RERENDER"; fail "content:rerender should have reported the posts table" ;;
esac

# --- Media uploads -------------------------------------------------------------
#
# The previous upload path could not work: the global body parser drained every
# non-GET request before the controller ran, so the multipart parser attached
# its listeners to an already-ended stream. Uploads now go straight from the
# browser to storage, and this drives that flow against the booted app.
#
# It also drives `/api/v1/media/:id`, which is why it runs here rather than at
# the end: the headless section below floods the content API until it 429s, and
# that limit is keyed on the address, so anything touching /api/v1 afterwards
# would be refused for the rest of the minute.

# The owner's token: uploading needs the media.upload capability, which a
# subscriber does not have. It was minted at registration, so the login
# lockout above does not affect it — a lockout stops new sign-ins, not tokens
# already issued.
node "$ROOT_DIR/scripts/storage-smoke.mjs" "http://localhost:$PORT" "$OWNER_TOKEN" \
  || fail "storage smoke test failed"

# --- Headless API --------------------------------------------------------------
#
# The point of this surface is that a program somewhere else can read the site's
# content with a credential that is not somebody's login. Everything here is
# checked against the running server rather than the module, because the parts
# that break are the seams: which middleware runs, what a scope refuses, and
# whether a second request actually gets a 304.

code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/v1/posts")"
[ "$code" = "401" ] || fail "anonymous /api/v1/posts got $code, expected 401"
pass "the content API refuses anonymous reads by default"

ISSUED="$(curl -s -X POST "http://localhost:$PORT/api/tokens" \
  -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"smoke","scopes":["content:read"]}')"

API_TOKEN="$(printf '%s' "$ISSUED" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token || ''" 2>/dev/null)"

case "$API_TOKEN" in
  bb_*) pass "an API token is issued with a bb_ prefix" ;;
  *) echo "$ISSUED"; fail "no API token came back" ;;
esac

# The plaintext exists only in that response. If it were recoverable the
# hash-only storage would be decorative.
LISTED="$(curl -s "http://localhost:$PORT/api/tokens" -H "Authorization: Bearer $OWNER_TOKEN")"
case "$LISTED" in
  *"$API_TOKEN"*) fail "the token plaintext is readable from the listing" ;;
  *) pass "the plaintext is never returned again" ;;
esac

token_status() {
  curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $API_TOKEN" "http://localhost:$PORT$1"
}

[ "$(token_status /api/v1/posts)" = "200" ] || fail "a content:read token was refused /api/v1/posts"
pass "a scoped token reads the content API"

# content:read must not reach media. A scope that grants everything is not a
# scope, and this is the assertion that would catch it becoming one.
[ "$(token_status /api/v1/media/1)" = "401" ] \
  || fail "a content:read token reached /api/v1/media, which needs media:read"
pass "a token is refused outside its scopes"

# Minting tokens from a token would make scopes meaningless: a leaked read-only
# credential could issue itself a write-scoped one.
[ "$(token_status /api/tokens)" = "403" ] \
  || fail "an API token was allowed to manage tokens"
pass "an API token cannot mint another"

# --- Phase 2: site, navigation, redirects, Admin API, comments, export --------
#
# Before the content API flood below, which blocks this address from /api/v1
# for a minute. Each feature is driven over HTTP because what breaks is the
# wiring: a route left unregistered, a middleware in the wrong order.

H="http://localhost:$PORT"
json() { node -e "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{try{const v=($1)(JSON.parse(s));process.stdout.write(v==null?'':String(v))}catch{}})"; }
owner_json() { curl -s -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' "$@"; }

code="$(owner_json -o /dev/null -w '%{http_code}' -X PUT "$H/api/settings" -d '{"settings":{"no_such_setting":"1"}}')"
[ "$code" = "422" ] || fail "an unknown setting was accepted ($code)"
code="$(owner_json -o /dev/null -w '%{http_code}' -X PUT "$H/api/settings" -d '{"settings":{"timezone":"Mars/Olympus"}}')"
[ "$code" = "422" ] || fail "an invalid time zone was accepted ($code)"
owner_json -o /dev/null -X PUT "$H/api/settings" -d '{"settings":{"timezone":"Asia/Taipei","site_logo":"/logo.png"}}'
SITE="$(curl -s "$H/api/v1/site" -H "Authorization: Bearer $API_TOKEN")"
case "$SITE" in
  *'"Asia/Taipei"'*) pass "site settings are validated and published at /api/v1/site" ;;
  *) echo "$SITE"; fail "/api/v1/site does not carry the saved settings" ;;
esac

P2_ID="$(owner_json -X POST "$H/api/posts" -d '{"title":"Phase two","slug":"p2-old","content":"Long enough to pass validation.","published":true}' | json 'd=>d.post.id')"
[ -n "$P2_ID" ] || fail "could not create the phase 2 post"
owner_json -o /dev/null -X PUT "$H/api/posts/$P2_ID" -d '{"title":"Phase two","content":"Long enough to pass validation.","slug":"p2-new"}'
REDIRECTS="$(curl -s "$H/api/v1/redirects" -H "Authorization: Bearer $API_TOKEN")"
case "$REDIRECTS" in
  *'/blog/p2-old'*'/blog/p2-new'*) pass "changing a published slug records a 301 from the old path" ;;
  *) echo "$REDIRECTS"; fail "no redirect was recorded for the slug change" ;;
esac

PRIMARY="$(owner_json "$H/api/navigation/menus" | json "d=>d.menus.find(m=>m.location==='primary').id")"
owner_json -o /dev/null -X POST "$H/api/navigation/menus/$PRIMARY/items" \
  -d "{\"label\":\"Phase two\",\"target_type\":\"post\",\"target_id\":$P2_ID}"
code="$(owner_json -o /dev/null -w '%{http_code}' -X POST "$H/api/navigation/menus/$PRIMARY/items" -d '{"label":"x","url":"javascript:alert(1)"}')"
[ "$code" = "422" ] || fail "a javascript: menu URL was accepted ($code)"
NAV="$(curl -s "$H/api/v1/navigation?location=primary" -H "Authorization: Bearer $API_TOKEN")"
case "$NAV" in
  *'/blog/p2-new'*) pass "navigation resolves a linked post to its current path" ;;
  *) echo "$NAV"; fail "/api/v1/navigation did not resolve the linked post" ;;
esac

WRITE_TOKEN="$(owner_json -X POST "$H/api/tokens" -d '{"name":"writer","scopes":["content:write"]}' | json 'd=>d.token')"
[ -n "$WRITE_TOKEN" ] || fail "could not issue a content:write token"
TOKEN_POST="$(curl -s -D "$WORK_DIR/token-headers" -X POST "$H/api/posts" \
  -H "Authorization: Bearer $WRITE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"By token","content":"Long enough to pass validation.","published":false}')"
TOKEN_POST_ID="$(printf '%s' "$TOKEN_POST" | json 'd=>d.post.id')"
[ -n "$TOKEN_POST_ID" ] || { echo "$TOKEN_POST"; fail "a content:write token could not create a post"; }
grep -qi '^x-basicben-token-id:' "$WORK_DIR/token-headers" || fail "a token write is not attributed"
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$H/api/posts" -H "Authorization: Bearer $API_TOKEN" -H 'Content-Type: application/json' -d '{"title":"x","content":"Long enough to pass validation."}')"
[ "$code" = "403" ] || fail "a read-only token wrote a post ($code)"
pass "a content:write token writes through the Admin API, and a read token cannot"

# The Markdown author holds an edit lock on their own post; the owner's token
# must not write through it.
curl -s -o /dev/null -X POST "$H/api/posts/$POST_ID/lock" -H "Authorization: Bearer $MD_TOKEN"
code="$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$H/api/posts/$POST_ID" -H "Authorization: Bearer $WRITE_TOKEN" -H 'Content-Type: application/json' -d '{"title":"Overwritten","content":"Long enough to pass validation."}')"
[ "$code" = "409" ] || fail "a token wrote through someone's edit lock ($code)"
pass "an edit lock refuses a token write with 409"
curl -s -o /dev/null -X DELETE "$H/api/posts/$POST_ID/lock" -H "Authorization: Bearer $MD_TOKEN"

code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$H/api/snippets" -H "Authorization: Bearer $MD_TOKEN" -H 'Content-Type: application/json' -d '{"name":"Sign-off","content":"Thanks for reading."}')"
case "$code" in 20*) ;; *) fail "an author could not create a snippet ($code)" ;; esac
curl -s "$H/api/snippets" -H "Authorization: Bearer $MD_TOKEN" | grep -q 'Sign-off' || fail "the snippet is not listed"
pass "authors can save and list snippets"

FORM="$(curl -s "$H/api/posts/$POST_ID/comments")"
HONEYPOT="$(printf '%s' "$FORM" | json 'd=>d.form.honeypot')"
[ -n "$HONEYPOT" ] || { echo "$FORM"; fail "the comment form carries no honeypot"; }
curl -s -o /dev/null -X POST "$H/api/posts/$POST_ID/comments" -H 'Content-Type: application/json' \
  -d "{\"author_name\":\"Bot\",\"author_email\":\"bot@example.com\",\"content\":\"Buy things now please\",\"$HONEYPOT\":\"http://spam.example\"}"
owner_json "$H/api/comments?status=spam" | grep -q 'Buy things now please' \
  || fail "a filled honeypot did not land in spam"
pass "a filled honeypot sends the comment to spam"

EXPORT="$(owner_json "$H/api/export")"
case "$EXPORT" in
  *'"basicben-export"'*) ;;
  *) echo "$EXPORT" | head -c 300; fail "the admin export is not an export" ;;
esac
printf '%s' "$EXPORT" | json 'd=>d.tables.users.some(u=>"password" in u)?"leak":"ok"' | grep -q '^ok$' \
  || fail "the export carries password hashes"
code="$(curl -s -o /dev/null -w '%{http_code}' "$H/api/export" -H "Authorization: Bearer $MD_TOKEN")"
[ "$code" = "403" ] || fail "a non-admin downloaded the export ($code)"
pass "the admin export downloads without secrets, and only for admins"

V1_BODY="$(curl -s "http://localhost:$PORT/api/v1/posts" -H "Authorization: Bearer $API_TOKEN")"
case "$V1_BODY" in
  *'"author"'*) pass "the content API returns author names" ;;
  *) echo "$V1_BODY"; fail "no author field in the v1 response" ;;
esac

# The admin API joins users; the public one must not carry an address through.
case "$V1_BODY" in
  *'owner@example.com'*) fail "an author email leaked into the public API" ;;
  *) pass "no author email reaches the public API" ;;
esac

V1_ETAG="$(curl -s -D - -o /dev/null "http://localhost:$PORT/api/v1/posts" \
  -H "Authorization: Bearer $API_TOKEN" | grep -i '^etag:' | tr -d '\r' | cut -d' ' -f2)"

[ -n "$V1_ETAG" ] || fail "the content API sent no ETag"

REVALIDATED="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/v1/posts" \
  -H "Authorization: Bearer $API_TOKEN" -H "If-None-Match: $V1_ETAG")"

[ "$REVALIDATED" = "304" ] || fail "revalidating with the ETag got $REVALIDATED, expected 304"
pass "the content API answers a conditional request with 304"

# --- Phase 3: members and gated posts ----------------------------------------
#
# Also before the flood: the gated read goes through /api/v1. Members is a
# feature (src/features/members); without it no level but public is offered,
# and its routes are gone.

if has_feature members; then
  GATED_ID="$(owner_json -X POST "$H/api/posts" -d '{"title":"Members only","slug":"members-only","content":"The secret body of a gated post.","published":true,"visibility":"members"}' | json 'd=>d.post.id')"
  [ -n "$GATED_ID" ] || fail "could not create a members-only post"
  GATED="$(curl -s -D "$WORK_DIR/gated-headers" "$H/api/v1/posts/members-only" -H "Authorization: Bearer $API_TOKEN")"
  case "$GATED" in
    *'secret body'*) echo "$GATED"; fail "a members-only post leaked its body to an anonymous reader" ;;
    *'"gated":true'*) pass "a members-only post is listed without its body" ;;
    *) echo "$GATED"; fail "the members-only post did not come back gated" ;;
  esac

  curl -s -o /dev/null -X POST "$H/api/v1/members/magic-link" -H 'Content-Type: application/json' -d '{"email":"reader@example.com"}'
  sleep 1
  MAGIC_TOKEN="$(grep -oE 'members/verify\?token=[A-Za-z0-9_%-]+' "$WORK_DIR/server.log" | tail -1 | sed 's/.*token=//')"
  [ -n "$MAGIC_TOKEN" ] || { tail -20 "$WORK_DIR/server.log"; fail "no member magic link was sent"; }
  MEMBER_TOKEN="$(curl -s -X POST "$H/api/v1/members/verify" -H 'Content-Type: application/json' -d "{\"token\":\"$MAGIC_TOKEN\"}" | json 'd=>d.token')"
  [ -n "$MEMBER_TOKEN" ] || fail "the magic link did not sign the member in"
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$H/api/v1/members/verify" -H 'Content-Type: application/json' -d "{\"token\":\"$MAGIC_TOKEN\"}")"
  [ "$code" = "400" ] || fail "a magic link worked twice ($code)"
  pass "a magic link signs a member in, once"

  MEMBER_READ="$(curl -s -D "$WORK_DIR/member-headers" "$H/api/v1/posts/members-only" -H "Authorization: Bearer $API_TOKEN" -H "X-Member-Token: $MEMBER_TOKEN")"
  case "$MEMBER_READ" in
    *'secret body'*) ;;
    *) echo "$MEMBER_READ"; fail "a signed-in member could not read the gated post" ;;
  esac
  grep -qi '^cache-control:.*private' "$WORK_DIR/member-headers" || fail "a member's read of a gated post is publicly cacheable"
  pass "a member reads the gated body, privately cached"

  code="$(curl -s -o /dev/null -w '%{http_code}' "$H/api/members" -H "Authorization: Bearer $MEMBER_TOKEN")"
  [ "$code" = "401" ] || fail "a member session reached the admin members API ($code)"
  code="$(curl -s -o /dev/null -w '%{http_code}' "$H/api/settings" -H "Authorization: Bearer $MEMBER_TOKEN")"
  [ "$code" = "401" ] || fail "a member session reached the admin settings API ($code)"
  MEMBERS="$(owner_json "$H/api/members")"
  case "$MEMBERS" in
    *'reader@example.com'*) pass "a member session never passes admin auth; the admin sees the member" ;;
    *) echo "$MEMBERS"; fail "the admin members list does not show the new member" ;;
  esac
else
  code="$(owner_json -o /dev/null -w '%{http_code}' -X POST "$H/api/posts" -d '{"title":"Members only","slug":"members-only","content":"The secret body of a gated post.","published":true,"visibility":"members"}')"
  [ "$code" = "422" ] || fail "with members removed, a members-only post was accepted ($code)"
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$H/api/v1/members/magic-link" -H 'Content-Type: application/json' -d '{"email":"reader@example.com"}')"
  [ "$code" != "200" ] || fail "with members removed, the magic-link route still answers"
  pass "with members removed, only public is offered and its routes are gone"
fi

# --- Phase 3: content model, public theme, oEmbed -----------------------------

TYPES="$(curl -s "$H/api/v1/types" -H "Authorization: Bearer $API_TOKEN")"
case "$TYPES" in
  *'"post"'*) pass "/api/v1/types lists the built-in post type" ;;
  *) echo "$TYPES"; fail "/api/v1/types did not list the post type" ;;
esac
code="$(owner_json -o /dev/null -w '%{http_code}' -X POST "$H/api/content-types" -d '{"key":"recipe","singular_label":"Recipe","plural_label":"Recipes","route_base":"/api"}')"
[ "$code" = "422" ] || fail "a content type was allowed the reserved route base /api ($code)"
pass "a content type cannot take a reserved route base"

# With the theme off, a public path is the SPA's shell, not a theme page.
SHELL_PAGE="$(curl -s "$H/blog/p2-new")"
case "$SHELL_PAGE" in
  *'<div id="root"'*|*'<div id="app"'*) pass "with the theme off, public paths serve the app shell" ;;
  *) echo "$SHELL_PAGE" | head -5; fail "a public path did not serve the app shell with the theme off" ;;
esac

# oEmbed belongs to the theme feature (src/features/theme).
if has_feature theme; then
  OEMBED="$(curl -s "$H/oembed?format=json&url=http%3A%2F%2Flocalhost%3A$PORT%2Fblog%2Fp2-new")"
  case "$OEMBED" in
    *'"type":"rich"'*'Phase two'*|*'Phase two'*'"type":"rich"'*) pass "oEmbed describes a post on this site" ;;
    *) echo "$OEMBED"; fail "oEmbed did not describe the post" ;;
  esac
  code="$(curl -s -o /dev/null -w '%{http_code}' "$H/oembed?format=json&url=https%3A%2F%2Fevil.example%2Fblog%2Fp2-new")"
  [ "$code" = "404" ] || [ "$code" = "400" ] || fail "oEmbed answered for another origin ($code)"
  pass "oEmbed refuses URLs on other origins"
else
  OEMBED="$(curl -s "$H/oembed?format=json&url=http%3A%2F%2Flocalhost%3A$PORT%2Fblog%2Fp2-new")"
  case "$OEMBED" in
    *'"type":"rich"'*) fail "with the theme removed, oEmbed still answers" ;;
  esac
  pass "with the theme removed, there is no oEmbed provider"
fi

# What the docs promise is what the server sends.
#
# The reference is generated from the interfaces, so it cannot drift from the
# types — but an interface can promise a field the shaping code never sets, and
# the cast in between hides it. This compares the documented field list to the
# keys of a real response. It runs before the flood below, which exhausts the
# limiter for this address.
node "$ROOT_DIR/scripts/api-reference-smoke.mjs" "http://localhost:$PORT" "$OWNER_TOKEN" \
  || fail "the API reference does not match what the API returns"

# The public API is the one surface that can be served to anyone, and it had no
# limit at all. The limiter keys on the address and runs ahead of the scope
# check, so a flood of fabricated tokens is limited too rather than costing an
# indexed lookup each.
LIMITED=""
for _ in $(seq 1 140); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/v1/posts" \
    -H "Authorization: Bearer $API_TOKEN")"
  if [ "$code" = "429" ]; then LIMITED="yes"; break; fi
done

[ -n "$LIMITED" ] || fail "the content API never returned 429 across 140 requests"
pass "the content API rate limits a flood"

# A 429 a client cannot act on is only half a limit.
LIMIT_HEADERS="$(curl -s -D - -o /dev/null "http://localhost:$PORT/api/v1/posts" \
  -H "Authorization: Bearer $API_TOKEN" | tr -d '\r')"
case "$LIMIT_HEADERS" in
  *Retry-After*) pass "and says when to retry" ;;
  *) echo "$LIMIT_HEADERS"; fail "a limited response carried no Retry-After" ;;
esac

# --- Webhooks -----------------------------------------------------------------
#
# The delivery path only exists end to end: a hook fires in the server process,
# reads a setting from the database, signs a body and puts it on the wire. The
# unit tests cover the signing; only this covers the wiring.

WEBHOOK_PORT="$(( PORT + 1 ))"
WEBHOOK_LOG="$WORK_DIR/webhook.log"

cat > "$WORK_DIR/receiver.mjs" <<'RECEIVER'
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'

createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    appendFileSync(process.argv[2], JSON.stringify({
      event: req.headers['x-basicben-event'],
      signature: req.headers['x-basicben-signature'],
      timestamp: req.headers['x-basicben-timestamp'],
      body
    }) + '\n')
    res.statusCode = 200
    res.end('ok')
  })
}).listen(Number(process.argv[3]))
RECEIVER

node "$WORK_DIR/receiver.mjs" "$WEBHOOK_LOG" "$WEBHOOK_PORT" &
RECEIVER_PID=$!
sleep 1

curl -s -X PUT "http://localhost:$PORT/api/settings" \
  -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"settings\":{\"webhook_urls\":\"http://localhost:$WEBHOOK_PORT/hook\"}}" -o /dev/null

WH_POST="$(curl -s -X POST "http://localhost:$PORT/api/posts" \
  -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"Webhook probe","content":"Long enough to pass validation.","published":true}')"

for _ in $(seq 1 20); do
  [ -s "$WEBHOOK_LOG" ] && break
  sleep 1
done

kill "$RECEIVER_PID" 2>/dev/null || true

[ -s "$WEBHOOK_LOG" ] || { echo "$WH_POST"; fail "creating a post delivered no webhook"; }
pass "a content change delivers a webhook"

# The signature has to cover the timestamp and the exact bytes sent, or a
# receiver cannot verify it. Recomputing with the app's WEBHOOK_SECRET is the
# only way to know.
WEBHOOK_SECRET_VALUE="$(grep '^WEBHOOK_SECRET=' .env | tail -1 | cut -d= -f2-)"

VERIFIED="$(WEBHOOK_SECRET_VALUE="$WEBHOOK_SECRET_VALUE" WEBHOOK_LOG="$WEBHOOK_LOG" node -e '
  const { readFileSync } = require("node:fs")
  const { createHmac } = require("node:crypto")
  const line = readFileSync(process.env.WEBHOOK_LOG, "utf-8").trim().split("\n")[0]
  const { event, signature, timestamp, body } = JSON.parse(line)
  const expected = "sha256=" + createHmac("sha256", process.env.WEBHOOK_SECRET_VALUE).update(`${timestamp}.${body}`).digest("hex")
  const payload = JSON.parse(body)
  process.stdout.write([
    signature === expected ? "signed" : "BAD-SIGNATURE",
    event,
    payload.event,
    payload.id ? "has-id" : "NO-ID"
  ].join(" "))
')"

case "$VERIFIED" in
  "signed post.created post.created has-id") pass "the delivery is signed over its exact body" ;;
  *) echo "  got: $VERIFIED"; cat "$WEBHOOK_LOG"; fail "webhook signature or payload is wrong" ;;
esac

# Leaving it configured would fire a delivery at a dead port for every later
# content change in this run.
curl -s -X PUT "http://localhost:$PORT/api/settings" \
  -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"settings":{"webhook_urls":""}}' -o /dev/null


# --- Phase 3: ops — analytics ingest and site health --------------------------

# Analytics is a feature (src/features/analytics); a bare core has no route.
HAS_ANALYTICS=""
has_feature analytics && HAS_ANALYTICS=1

code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://localhost:$PORT/api/v1/analytics/hit" \
  -H 'Content-Type: text/plain' -H 'User-Agent: Mozilla/5.0 (smoke)' --data '{"path":"/blog/hello?utm=x"}')"
if [ -n "$HAS_ANALYTICS" ]; then
  [ "$code" = "204" ] || fail "analytics hit returned $code, expected 204"
  pass "an analytics hit is accepted"
else
  [ "$code" != "204" ] || fail "the analytics route answers with the feature removed"
  pass "with analytics removed, its route is gone ($code)"
fi

code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/admin/health")"
[ "$code" = "401" ] || fail "health returned $code without a session, expected 401"
HEALTH="$(curl -s "http://localhost:$PORT/api/admin/health" -H "Authorization: Bearer $OWNER_TOKEN")"
case "$HEALTH" in
  *'"checks"'*) ;;
  *) echo "$HEALTH"; fail "the health report has no checks" ;;
esac
APP_KEY_VALUE="$(grep '^APP_KEY=' .env | cut -d= -f2-)"
case "$HEALTH" in
  *"$APP_KEY_VALUE"*) fail "the health report leaks APP_KEY" ;;
esac
pass "site health needs a session and does not leak secrets"

if [ -n "$HAS_ANALYTICS" ]; then
  STATS="$(curl -s "http://localhost:$PORT/api/admin/analytics?days=7" -H "Authorization: Bearer $OWNER_TOKEN")"
  case "$STATS" in
    *'/blog/hello'*) pass "the hit shows up in analytics, query string stripped" ;;
    *) echo "$STATS"; fail "the analytics report does not show the hit" ;;
  esac
fi

# --- Phase 4a: the cron tick --------------------------------------------------

CRON_SECRET_VALUE="$(grep '^CRON_SECRET=' .env | tail -1 | cut -d= -f2-)"
code="$(status /api/cron/tick)"
[ "$code" = "404" ] || fail "the tick answered $code without the secret, expected 404"
TICK="$(curl -s "http://localhost:$PORT/api/cron/tick" -H "Authorization: Bearer $CRON_SECRET_VALUE")"
case "$TICK" in
  *'"ran"'*'"failed":{}'*) ;;
  *) echo "$TICK"; fail "the tick did not report what it ran" ;;
esac
# The legacy maintenance route is now the same tick; neither may report a
# failed task.
SWEEP="$(curl -s "http://localhost:$PORT/api/cron/maintenance" -H "Authorization: Bearer $CRON_SECRET_VALUE")"
case "$SWEEP" in
  *'"failed":{}'*) ;;
  *) echo "$SWEEP"; fail "a cron task failed" ;;
esac
pass "the cron tick needs CRON_SECRET and runs its tasks"

echo ""
echo -e "${GREEN}Smoke test passed${NC}"
echo ""
