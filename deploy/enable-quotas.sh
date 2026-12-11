#!/usr/bin/env bash
# Enable filesystem quotas on / (where homes and the NAS live) and apply the
# shared-account caps. Old-style quota files are used because the ext4 quota
# feature is not enabled; this works without reformatting.
set -euo pipefail

if ! mount | grep -q ' / ext4 .*usrquota'; then
  mount -o remount,usrquota,grpquota /
fi

if [ ! -f /aquota.user ] || [ ! -f /aquota.group ]; then
  quotacheck -cugm /
fi

quotaon -vug / 2>/dev/null || true

# Persist across reboot.
if ! grep -Eq '^[^#].*[[:space:]]/[[:space:]]+ext4[[:space:]]+.*usrquota' /etc/fstab; then
  cp /etc/fstab "/etc/fstab.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  sed -i -E 's#^([^#].*[[:space:]]/[[:space:]]+ext4[[:space:]]+)([^[:space:]]+)(.*)$#\1\2,usrquota,grpquota\3#' /etc/fstab
fi

# soft / hard blocks (1K blocks) and inodes; 0 = unlimited.
setquota -u cqst_prof    209715200 230686720 1000000 1100000 /
setquota -u cqst_student 209715200 230686720 1000000 1100000 /
setquota -u cqst_server   62914560  73400320  500000  550000 /
setquota -u user          20971520  26214400  200000  220000 /
setquota -g cqst-nas     524288000 576716800 2000000 2200000 /

echo "--- quota state ---"
quotaon -p / || true
echo "--- report ---"
repquota -s / | sed -n '1,40p'
