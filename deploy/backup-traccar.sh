#!/bin/sh
set -eu
umask 077

case "${BACKUP_RETENTION_DAYS:-14}" in
  ""|*[!0-9]*)
    echo "BACKUP_RETENTION_DAYS must be a positive integer." >&2
    exit 1
    ;;
esac

if [ "$BACKUP_RETENTION_DAYS" -lt 1 ]; then
  echo "BACKUP_RETENTION_DAYS must be at least 1." >&2
  exit 1
fi

timestamp="$(date -u +%Y%m%d%H%M%S)"
archive="/backups/traccar-${timestamp}.dump"
restore_db="restore_check_${timestamp}"

cleanup_restore_database() {
  dropdb --if-exists --maintenance-db=postgres "$restore_db" >/dev/null
}
trap cleanup_restore_database EXIT

pg_dump \
  --format=custom \
  --no-owner \
  --no-acl \
  --file="$archive"

createdb \
  --maintenance-db=postgres \
  --template=template0 \
  "$restore_db"

pg_restore \
  --exit-on-error \
  --no-owner \
  --no-acl \
  --dbname="$restore_db" \
  "$archive"

table_count="$(
  psql \
    --dbname="$restore_db" \
    --no-align \
    --tuples-only \
    --command="SELECT COUNT(*) FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
)"

if [ "$table_count" -lt 1 ]; then
  echo "Restore verification found no application tables." >&2
  exit 1
fi

cleanup_restore_database
trap - EXIT

echo "Backup and restore verification succeeded: ${archive} (${table_count} tables)."

find /backups \
  -maxdepth 1 \
  -type f \
  -name 'traccar-*.dump' \
  -mtime "+$((BACKUP_RETENTION_DAYS - 1))" \
  -delete
