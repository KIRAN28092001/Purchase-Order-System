#!/bin/bash
# Rebuild a throwaway local database and run every migration plus the tests.
# usage: PGHOST=<socket dir> PGPORT=<port> supabase/tests/run_local.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGUSER=postgres
# The app works in the company time zone (setting "timezone"), so the tests do too.
export PGTZ=Pacific/Honolulu
dropdb --if-exists mca_test && createdb mca_test
P="psql -q -X -v ON_ERROR_STOP=1 -d mca_test"
$P -f supabase/tests/supabase_stub.sql
for f in supabase/migrations/*.sql; do echo "migrate $(basename "$f")"; $P -f "$f"; done
for f in supabase/tests/test_*.sql; do echo "test    $(basename "$f")"; $P -f "$f"; done
echo "test    concurrency_numbering.sh"; supabase/tests/concurrency_numbering.sh
echo "ALL PASSED"
