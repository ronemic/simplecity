#!/usr/bin/env bash
# Builds an empty database each way we document (every migration in order, and
# both bootstrap files), then runs supabase/checks against each one.
#
# Point PGHOST, PGUSER and PGPASSWORD at a throwaway Postgres server. It creates
# roles there and replaces databases named simplecity_check_*.
set -euo pipefail
cd "$(dirname "$0")/../supabase"

export PGOPTIONS="-c client_min_messages=warning"
failed=0

run_sql() {
  psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --dbname "$1" --output /dev/null --file "$2"
}

build() {
  local database="$1" file
  shift
  dropdb --if-exists "$database"
  createdb "$database"
  for file in checks/supabase_stub.sql "$@"; do
    run_sql "$database" "$file" || { echo "::error::$database: $file could not be applied"; return 1; }
  done
}

check() {
  local database="$1" name
  for name in rate_limits summary_cards card_events public_access; do
    if run_sql "$database" "checks/$name.sql"; then
      echo "ok     $database $name"
    else
      echo "::error::$database: the $name check failed"
      failed=1
    fi
  done
}

for source in migrations bootstrap_full bootstrap_county; do
  if [ "$source" = migrations ]; then files=(migrations/*.sql); else files=("$source.sql"); fi
  if build "simplecity_check_$source" "${files[@]}"; then
    check "simplecity_check_$source"
  else
    failed=1
  fi
done

exit "$failed"
