#!/bin/sh
# ED-129 one-shot fresh-install DB migration runner (PostgreSQL only).
#
# Applies the drizzle SQL files in enterprise/packages/db-schema/drizzle
# to DATABASE_URL in journal order (meta/_journal.json entries), using
# psql from the postgres image. Files present on disk but absent from
# the journal are intentionally skipped: drizzle-kit migrate applies
# journal entries only.
#
# This bypasses drizzle-kit's __drizzle_migrations journal bookkeeping.
# Run it once against a FRESH database before the first `up`; the guard
# below makes a second run a no-op. Do not mix with `pnpm db:migrate`
# against the same database afterwards without baselining the journal.
set -eu

dialect=$(printf '%s' "${DATABASE_DIALECT:-postgresql}" | tr '[:upper:]' '[:lower:]')
if [ "$dialect" != "postgresql" ]; then
  echo "[db-migrate] unsupported DATABASE_DIALECT=$dialect (this runner is PostgreSQL-only)" >&2
  exit 1
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "[db-migrate] DATABASE_URL is required" >&2
  exit 1
fi

journal=/migrations/meta/_journal.json
if [ ! -f "$journal" ]; then
  echo "[db-migrate] journal not found: $journal" >&2
  exit 1
fi

existing=$(psql "$DATABASE_URL" -tAX -c "SELECT to_regclass('public.enterprise_runtime_policy_snapshots') IS NOT NULL")
if [ "$existing" = "t" ]; then
  echo "[db-migrate] schema already present (enterprise_runtime_policy_snapshots exists); skipping"
  exit 0
fi

taglist=$(mktemp)
trap 'rm -f "$taglist"' EXIT
grep -o '"tag": *"[^"]*"' "$journal" | sed 's/.*"\([^"]*\)"$/\1/' > "$taglist"

count=0
while IFS= read -r tag; do
  file="/migrations/${tag}.sql"
  if [ ! -f "$file" ]; then
    echo "[db-migrate] journal entry missing file: $file" >&2
    exit 1
  fi
  echo "[db-migrate] applying $tag"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$file"
  count=$((count + 1))
done < "$taglist"
echo "[db-migrate] applied $count migrations"
