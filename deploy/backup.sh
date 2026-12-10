#!/usr/bin/env bash
# Nightly backup: database + storage + configuration.
# Retention: 30 days. Safe to run while the portal is live.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/cqst}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
PROJECT_ID="${PROJECT_ID:-cqst-portal}"
STAMP="$(date +%F_%H%M)"

DB_CONTAINER="${DB_CONTAINER:-supabase_db_${PROJECT_ID}}"
STORAGE_VOLUME="${STORAGE_VOLUME:-supabase_storage_${PROJECT_ID}}"
CONFIG_DIR="${CONFIG_DIR:-/opt/cqst-portal/deploy}"

mkdir -p "$BACKUP_DIR"

log() { printf '[backup] %s\n' "$*"; }

log "database -> db_${STAMP}.dump"
docker exec "$DB_CONTAINER" pg_dump -U postgres -d postgres -Fc \
  > "$BACKUP_DIR/db_${STAMP}.dump"

log "storage -> storage_${STAMP}.tar.gz"
docker run --rm \
  -v "${STORAGE_VOLUME}:/data:ro" \
  -v "${BACKUP_DIR}:/backup" \
  alpine:3.20 tar czf "/backup/storage_${STAMP}.tar.gz" -C /data . \
  || log "storage volume not found — skipping (check: docker volume ls)"

if [ -d "$CONFIG_DIR" ]; then
  log "configuration -> config_${STAMP}.tar.gz"
  tar czf "$BACKUP_DIR/config_${STAMP}.tar.gz" \
    -C "$CONFIG_DIR" .env Caddyfile docker-compose.yml 2>/dev/null || true
fi

# Integrity: a dump that cannot be listed is useless.
docker exec -i "$DB_CONTAINER" pg_restore --list \
  < "$BACKUP_DIR/db_${STAMP}.dump" > /dev/null

log "pruning older than ${RETENTION_DAYS} days"
find "$BACKUP_DIR" -type f -mtime "+${RETENTION_DAYS}" -delete

log "done: $(du -sh "$BACKUP_DIR" | cut -f1) total, $(find "$BACKUP_DIR" -type f | wc -l) files"
