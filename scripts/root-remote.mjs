#!/usr/bin/env node
/**
 * Runs one command as root on the CQST server over SSH (sudo -S).
 *
 *   SSH_HOST=... SSH_USER=... SSH_PASSWORD=... SUDO_PASSWORD=... \
 *     node scripts/root-remote.mjs "command"
 *
 * The command is base64-encoded so quoting never depends on the remote shell.
 * Passwords are read from the environment only, never written to disk.
 */
import { createHash } from 'node:crypto'

import { Client } from 'ssh2'

const host = process.env.SSH_HOST
const username = process.env.SSH_USER
const password = process.env.SSH_PASSWORD
const sudoPassword = process.env.SUDO_PASSWORD ?? password
const expectedHostKey = process.env.SSH_HOST_SHA256?.replace(/^SHA256:/i, '').trim()
const command = process.argv.slice(2).join(' ')

if (!host || !username || !password || !sudoPassword) {
  console.error('SSH_HOST, SSH_USER, SSH_PASSWORD and SUDO_PASSWORD are required.')
  process.exit(1)
}

if (!expectedHostKey) {
  console.error(
    'SSH_HOST_SHA256 is required. Get it with: ssh-keyscan -t ed25519 <host> | ssh-keygen -lf -',
  )
  process.exit(1)
}

if (!command) {
  console.error('Pass a command to run.')
  process.exit(1)
}

const encoded = Buffer.from(command, 'utf8').toString('base64')
const remote = `sudo -S -p '' bash -c 'echo ${encoded} | base64 -d | bash'`

const conn = new Client()
let stdout = ''
let stderr = ''

conn
  .on('ready', () => {
    conn.exec(remote, (error, stream) => {
      if (error) {
        console.error(`exec failed: ${error.message}`)
        conn.end()
        process.exit(1)
      }

      stream.write(`${sudoPassword}\n`)
      stream.end()

      stream
        .on('close', (code) => {
          if (stdout) process.stdout.write(stdout)
          if (stderr) process.stderr.write(stderr)
          conn.end()
          process.exit(code ?? 0)
        })
        .on('data', (data) => {
          stdout += data.toString()
        })

      stream.stderr.on('data', (data) => {
        stderr += data.toString()
      })
    })
  })
  .on('error', (error) => {
    console.error(`connection failed: ${error.message}`)
    process.exit(1)
  })
  .connect({
    host,
    port: 22,
    username,
    password,
    readyTimeout: 20000,
    hostVerifier: (key) =>
      createHash('sha256')
        .update(key)
        .digest('base64')
        .replace(/=+$/, '') === expectedHostKey.replace(/=+$/, ''),
    algorithms: {
      serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256'],
    },
  })
