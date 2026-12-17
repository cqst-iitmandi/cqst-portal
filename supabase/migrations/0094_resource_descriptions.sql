-- Fill in the two seeded resource rows added from the resources manager UI.
update public.resources
set description = 'Campus HPC workstation at 172.18.72.31 (SSH port 22). AMD EPYC 9534 (128 threads), 30 GiB RAM, NVIDIA RTX A1000 8 GB.

Fair use: up to 96 CPU threads, 22 GB RAM, one GPU job at a time. Use the portal Compute page (Pueue queues: cpu 4 parallel slots, gpu 1 slot) for long runs.
Storage: /srv/cqst/jobs/<account>/<job-ref> is scratch and is deleted 7 days after its last write; NAS is not archival storage.
Software: Python/R packages go in a personal venv/conda; system-wide or licensed software needs an IT / Server / HPC Support ticket. No sudo.'
where code = 'CQST-HPC-01';

update public.resources
set description = 'JupyterHub + JupyterLab for interactive notebooks at http://172.18.72.31:8000 (campus LAN / IIT Mandi VPN only).

Use the shared role account shown in the credentials for your role. Jupyter is for short interactive work; long training jobs must use the portal Compute page (Pueue) so they are queued and fair-use capped.
Limits: 96 CPU threads, 22 GB RAM, one GPU job; no sudo; scratch files are cleaned up after 7 days without changes.'
where code = 'CQST-JUPYTER';

update public.resources
set resource_url = 'http://172.18.72.31:3000/guide/server'
where code = 'CQST-HPC-01' and (resource_url is null or resource_url = '');
