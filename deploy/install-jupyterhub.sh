#!/usr/bin/env bash
# JupyterHub for the two shared CQST login accounts, over HTTP on the LAN.
# HTTP is deliberate: the centre asked to keep the current no-TLS setup. That
# means the shared-account password crosses the campus network in clear text,
# exactly as SSH password auth would without a tunnel; use SSH tunnels for
# anything sensitive.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get install -y python3-venv python3-dev build-essential >/dev/null

if [ ! -x /opt/jupyterhub/venv/bin/jupyterhub ]; then
  python3 -m venv /opt/jupyterhub/venv
  /opt/jupyterhub/venv/bin/pip install --upgrade pip wheel >/dev/null
  /opt/jupyterhub/venv/bin/pip install jupyterhub jupyterlab notebook pamela >/dev/null
fi

if [ ! -x /usr/local/bin/configurable-http-proxy ]; then
  npm install -g configurable-http-proxy >/dev/null
fi

# JupyterLab creates ~/.local/share/jupyter and ~/.jupyter on first spawn. Files
# created by an earlier root-run install can leave those parents root-owned and
# make the professor server fail with PermissionError.
for account in cqst_prof cqst_student; do
  for dir in .local .config .cache .jupyter; do
    [ -e "/home/$account/$dir" ] && chown -R "$account:$account" "/home/$account/$dir"
  done
done

install -d -o root -g root -m 0700 /etc/jupyterhub /var/lib/jupyterhub

if [ ! -f /var/lib/jupyterhub/jupyterhub_cookie_secret ]; then
  openssl rand -hex 32 > /var/lib/jupyterhub/jupyterhub_cookie_secret
  chmod 0600 /var/lib/jupyterhub/jupyterhub_cookie_secret
fi

cat > /etc/jupyterhub/jupyterhub_config.py <<'PY'
"""CQST JupyterHub: shared role accounts over the campus HTTP network."""

c = get_config()  # noqa: F821

c.JupyterHub.bind_url = 'http://0.0.0.0:8000'
c.JupyterHub.hub_bind_url = 'http://127.0.0.1:8081'
c.JupyterHub.db_url = 'sqlite:////var/lib/jupyterhub/jupyterhub.sqlite'
c.JupyterHub.cookie_secret_file = '/var/lib/jupyterhub/jupyterhub_cookie_secret'
c.JupyterHub.cleanup_servers = True
c.JupyterHub.authenticate_prometheus = False
c.ConfigurableHTTPProxy.command = '/usr/lib/node_modules/configurable-http-proxy/bin/configurable-http-proxy'

# Only the two role accounts. There is no per-person portal account here: the
# portal itself carries identity, JupyterHub carries the shared Linux identity.
c.Authenticator.allowed_users = {'cqst_prof', 'cqst_student'}
c.Authenticator.admin_users = {'user'}
c.Authenticator.allow_all = False
c.Authenticator.delete_invalid_users = False

# PAM login against the system account. open_sessions is off because the
# shared accounts already have a shell and no session setup is needed.
c.PAMAuthenticator.open_sessions = False
c.PAMAuthenticator.service = 'login'

c.Spawner.cmd = ['/opt/jupyterhub/venv/bin/jupyter-labhub']
c.Spawner.default_url = '/lab'
c.Spawner.notebook_dir = '/home/{username}'
c.Spawner.http_timeout = 60
c.Spawner.start_timeout = 90
c.Spawner.cpu_limit = None
c.Spawner.mem_limit = None

c.JupyterHub.services = []
PY

cat > /etc/systemd/system/jupyterhub.service <<'SERVICE'
[Unit]
Description=CQST JupyterHub (shared role accounts)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/jupyterhub
ExecStart=/opt/jupyterhub/venv/bin/jupyterhub -f /etc/jupyterhub/jupyterhub_config.py
Restart=on-failure
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
SERVICE

systemctl daemon-reload
systemctl enable --now jupyterhub.service

# Match the portal's campus firewall ranges; without this the service is healthy
# on loopback but unreachable from the LAN.
if command -v ufw >/dev/null 2>&1; then
  ufw allow from 10.0.0.0/8 to any port 8000 proto tcp >/dev/null 2>&1 || true
  ufw allow from 172.16.0.0/12 to any port 8000 proto tcp >/dev/null 2>&1 || true
  ufw allow from 192.168.0.0/16 to any port 8000 proto tcp >/dev/null 2>&1 || true
fi

sleep 3
systemctl --no-pager --lines=20 status jupyterhub.service || true
echo "--- listen ---"
ss -ltnp | grep ':8000' || true
