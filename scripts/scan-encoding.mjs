import fs from 'node:fs'
import path from 'node:path'

const roots = ['src', 'supabase', 'tests', 'docs']
const bad = []

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p)
    else if (/\.(ts|tsx|sql|md|mjs)$/.test(entry.name)) {
      const buf = fs.readFileSync(p)
      const text = buf.toString('utf8')
      if (text.includes('\uFFFD')) {
        const lines = text.split('\n')
        lines.forEach((line, i) => {
          if (line.includes('\uFFFD')) bad.push([p, i + 1, line.trim().slice(0, 90)])
        })
      }
      // Detect typical mojibake sequences
      if (/Ã|â€|Â/.test(text)) {
        const lines = text.split('\n')
        lines.forEach((line, i) => {
          if (/Ã|â€|Â/.test(line)) bad.push([p, i + 1, 'MOJIBAKE ' + line.trim().slice(0, 80)])
        })
      }
    }
  }
}

for (const r of roots) if (fs.existsSync(r)) walk(r)
for (const [p, n, l] of bad.slice(0, 60)) console.log(`${p}:${n}: ${l}`)
console.log('total', bad.length)
