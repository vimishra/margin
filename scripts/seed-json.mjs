// Writes the starter notes (scripts/seed-notes.mjs) as crates/margin-server/seed.json for the Rust server, which fills in
// the dates when it creates them: times are kept as milliseconds before "now", and today's and yesterday's dates in
// paths and text as {{today}} and {{yesterday}}. Run after changing scripts/seed-notes.mjs (npm run seed).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FIXED = Date.UTC(2001, 4, 15, 12, 0, 0)
const RealDate = Date
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [FIXED])) }
  static now() { return FIXED }
}
const { seedNotes } = await import('./seed-notes.mjs')
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const today = ymd(new Date(FIXED))
const yesterday = ymd(new Date(FIXED - 86400000))
const tokens = (s) => s.split(today).join('{{today}}').split(yesterday).join('{{yesterday}}')
const out = seedNotes().map((n) => {
  const o = {}
  for (const [k, v] of Object.entries(n)) {
    if (k === 'created' || k === 'updated') o[k + 'Ago'] = FIXED - new RealDate(v).getTime()
    else if (k === 'expires') o.expiresIn = new RealDate(v).getTime() - FIXED
    else o[k] = typeof v === 'string' ? tokens(v) : v
  }
  return o
})
const here = path.dirname(fileURLToPath(import.meta.url))
fs.writeFileSync(path.join(here, '..', 'crates', 'margin-server', 'seed.json'), JSON.stringify(out, null, 1) + '\n')
console.log(`Wrote ${out.length} starter notes.`)
