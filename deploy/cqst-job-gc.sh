#!/usr/bin/env bash
# Remove per-job scratch directories seven days after their last content write.
# Only /srv/cqst/jobs is touched: NAS project data is never deleted here.
# A directory is kept while anything inside it changed within the window, so a
# running job that keeps appending is not removed mid-run.
set -euo pipefail
ROOT=/srv/cqst/jobs
[ -d "$ROOT" ] || exit 0

find "$ROOT" -mindepth 2 -maxdepth 2 -type d -print0 |
  while IFS= read -r -d '' dir; do
    # Skip job directories with any entry modified in the last seven days.
    if [ -n "$(find "$dir" -mindepth 1 -newermt '-7 days' -print -quit 2>/dev/null)" ]; then
      continue
    fi
    [ -n "$(ls -A "$dir" 2>/dev/null)" ] || continue
    echo "removing $dir"
    rm -rf -- "$dir"
  done
