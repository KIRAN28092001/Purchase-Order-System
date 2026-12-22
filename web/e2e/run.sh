#!/bin/bash
# Local browser test: throwaway Postgres database + PostgREST + a fake Supabase auth
# server, then a Playwright walkthrough of the PO flow. Never touches a Supabase project.
# usage: PGHOST=<socket dir> PGPORT=<port> POSTGREST=<path to postgrest 12 binary> web/e2e/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGUSER=postgres
# The app works in the company time zone (setting "timezone"), so the tests do too.
export PGTZ=Pacific/Honolulu
WORK=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$WORK"' EXIT

dropdb --if-exists -f mca_e2e && createdb mca_e2e
P="psql -q -X -v ON_ERROR_STOP=1 -d mca_e2e"
$P -f supabase/tests/supabase_stub.sql
for f in supabase/migrations/*.sql; do $P -f "$f"; done
$P -f web/e2e/seed.sql

export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
cat > "$WORK/postgrest.conf" <<CONF
db-uri = "postgres://authenticator@/mca_e2e?host=$PGHOST&port=$PGPORT"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$JWT_SECRET"
server-port = 3001
CONF
"$POSTGREST" "$WORK/postgrest.conf" > "$WORK/postgrest.log" 2>&1 &
(cd web && VITE_SUPABASE_URL=http://localhost:4173 VITE_SUPABASE_ANON_KEY=local-test-anon npx vite build --outDir "$WORK/dist" --emptyOutDir > /dev/null)
node web/e2e/server.mjs "$WORK/dist" > "$WORK/server.log" 2>&1 &
sleep 2
mkdir -p "${SHOTS:=$WORK/shots}"
SHOTS="$SHOTS" NODE_PATH=$(npm root -g) node web/e2e/flow.mjs
node web/e2e/mcp.mjs
SHOTS="$SHOTS" NODE_PATH=$(npm root -g) node web/e2e/wo.mjs
