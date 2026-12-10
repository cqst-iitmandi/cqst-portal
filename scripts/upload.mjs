#!/usr/bin/env node
/** Uploads a file to the server over SFTP. */
import { Client } from 'ssh2'
import { readFileSync } from 'node:fs'

const host = process.env.SSH_HOST
const username = process.env.SSH_USER
const password = process.env.SSH_PASSWORD
const local = process.argv[2]
const remote = process.argv[3]

if (!host || !username || !password || !local || !remote) {
  console.error('usage: SSH_* env + localPath remotePath')
  process.exit(1)
}

const conn = new Client()

conn
  .on('ready', () => {
    conn.sftp((error, sftp) => {
      if (error) {
        console.error(error.message)
        process.exit(1)
      }
      sftp.fastPut(local, remote, (putError) => {
        if (putError) {
          console.error(putError.message)
          process.exit(1)
        }
        console.log(`uploaded ${local} -> ${remote}`)
        conn.end()
      })
    })
  })
  .on('error', (error) => {
    console.error(`connection failed: ${error.message}`)
    process.exit(1)
  })
  .connect({ host, port: 22, username, password, readyTimeout: 20000 })
