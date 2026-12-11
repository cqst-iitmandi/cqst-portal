#!/usr/bin/env bash
# Full backup before the confirmed production wipe.
set -euo pipefail

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT=/home/cqst_server/backups/pre-wipe-$STAMP
mkdir -p "$OUT"

echo "backup dir: $OUT"

echo "--- postgres dump ---"
docker exec supabase_db_cqst-portal pg_dump -U postgres -d postgres -Fc > "$OUT/postgres.dump"
ls -lh "$OUT/postgres.dump"

echo "--- storage volume ---"
STORAGE_CONTAINER=$(docker ps --format '{{.Names}}' | grep -i storage | head -1 || true)
if [ -z "$STORAGE_CONTAINER" ]; then
  echo "WARN: storage container not found; skipping storage archive" >&2
else
  echo "container: $STORAGE_CONTAINER"
  SRC=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/mnt"}}{{.Source}}{{end}}{{end}}' "$STORAGE_CONTAINER")
  if [ -z "$SRC" ]; then
    SRC=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/storage"}}{{.Source}}{{end}}{{end}}' "$STORAGE_CONTAINER")
  fi
  echo "source: ${SRC:-<none>}"
  if [ -n "$SRC" ] && [ -d "$SRC" ]; then
    tar -czf "$OUT/storage.tgz" -C "$SRC" .
    ls -lh "$OUT/storage.tgz"
  else
    echo "WARN: storage mount not found; using docker cp fallback" >&2
    docker cp "$STORAGE_CONTAINER:/mnt/." "$OUT/storage-files" 2>/dev/null || \
      docker cp "$STORAGE_CONTAINER:/var/lib/storage/." "$OUT/storage-files" 2>/dev/null || true
    if [ -d "$OUT/storage-files" ]; then tar -czf "$OUT/storage.tgz" -C "$OUT/storage-files" .; fi
  fi
fi

echo "--- checksums ---"
(cd "$OUT" && sha256sum * 2>/dev/null || true)
echo "backup complete: $OUT"
