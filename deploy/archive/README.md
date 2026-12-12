# Archived deploy scripts

Scripts here are retained for reference only. They target the PM2/Docker-era host or a
migration wave that has already run, and they must not be run against the current
systemd host (`cqst-portal.service`, user `cqstapp`).

| File                                           | Why it is archived                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [rollout-0024-0035.sh](./rollout-0024-0035.sh) | The 0024–0035 fresh-database sequence. Useful as a record of the order to apply the full history on an empty database; it still restarts PM2, which the live host no longer uses. Current deploys use [`../deploy-safe.sh`](../deploy-safe.sh) and the migration head. |

Superseded one-off rollouts (`rollout-0033-0041.sh`, `rollout-0042.sh`, `final-deploy.sh`),
pre-systemd helpers (`server-configure.sh`), the old shared-Pueue setup
(`configure-hpc-access.sh`), the pre-wipe helper (`pre-wipe-backup.sh`) and the
post-wave `verify-wave.sh` were deleted. Git history keeps them.

Current deploy and host scripts: see [../README.md](../README.md) and
[../../docs/DEPLOYMENT.md](../../docs/DEPLOYMENT.md).
