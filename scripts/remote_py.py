#!/usr/bin/env python3
"""Small Paramiko SSH helper for the CQST host.

Usage:
  SSH_HOST=... SSH_USER=... SSH_PASSWORD=... [SUDO_PASSWORD=...] \
    python scripts/remote_py.py run "command"

  ... python scripts/remote_py.py put local_path remote_path

Runs as root through sudo when SUDO_PASSWORD is set. No password is stored.
"""
from __future__ import annotations

import base64
import os
import shlex
import sys

import paramiko


def connect() -> paramiko.SSHClient:
    host = os.environ["SSH_HOST"]
    user = os.environ["SSH_USER"]
    password = os.environ["SSH_PASSWORD"]
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=host,
        port=int(os.environ.get("SSH_PORT", "22")),
        username=user,
        password=password,
        look_for_keys=False,
        allow_agent=False,
        timeout=20,
        banner_timeout=20,
        auth_timeout=20,
    )
    return client


def run(client: paramiko.SSHClient, command: str) -> int:
    sudo_password = os.environ.get("SUDO_PASSWORD")
    if sudo_password:
        encoded = base64.b64encode(command.encode()).decode()
        remote = f"sudo -S -p '' bash -c 'echo {encoded} | base64 -d | bash'"
    else:
        remote = command

    stdin, stdout, stderr = client.exec_command(remote, timeout=1800)
    if sudo_password:
        stdin.write(sudo_password + "\n")
        stdin.flush()
        stdin.channel.shutdown_write()

    out = stdout.read().decode(errors="replace")
    err = stderr.read().decode(errors="replace")
    code = stdout.channel.recv_exit_status()
    if out:
        sys.stdout.buffer.write(out.encode("utf-8", errors="replace"))
        sys.stdout.buffer.flush()
    if err:
        sys.stderr.buffer.write(err.encode("utf-8", errors="replace"))
        sys.stderr.buffer.flush()
    return code


def put(client: paramiko.SSHClient, local: str, remote: str) -> int:
    sftp = client.open_sftp()
    try:
        sftp.put(local, remote)
    finally:
        sftp.close()
    print(f"uploaded {local} -> {remote}")
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    mode = sys.argv[1]
    client = connect()
    try:
        if mode == "run":
            return run(client, " ".join(sys.argv[2:]))
        if mode == "put":
            return put(client, sys.argv[2], sys.argv[3])
        print(f"unknown mode {mode}", file=sys.stderr)
        return 2
    finally:
        client.close()


if __name__ == "__main__":
    raise SystemExit(main())
