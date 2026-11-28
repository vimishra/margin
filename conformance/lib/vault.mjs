// Scratch notes folders: writing notes as the specification describes them (section 3.2), and reading them back.
import fs from 'node:fs'
import path from 'node:path'

/** YYYY-MM-DD of a Date in local time. */
export const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/** The day `n` days from `day` (YYYY-MM-DD), in local time. */
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number)
  return ymd(new Date(y, m - 1, d + n))
}
export const today = () => ymd(new Date())

export function write(vault, rel, text) {
  const file = path.join(vault, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

/** A note file: front matter from `fields` (strings quoted, lists as YAML lists), then the page. */
export function note(fields, page) {
  const lines = ['---']
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) lines.push(`${k}:`, ...v.map((x) => `  - ${x}`))
    else if (typeof v === 'string') lines.push(`${k}: '${v.replace(/'/g, "''")}'`)
    else lines.push(`${k}: ${v}`)
  }
  lines.push('---')
  return `${lines.join('\n')}\n${page}\n`
}

export const read = (vault, rel) => fs.readFileSync(path.join(vault, rel), 'utf8')
export const exists = (vault, rel) => fs.existsSync(path.join(vault, rel))

/** Split a note file into its front matter lines (key order kept) and its page. Enough YAML for the checks. */
export function parse(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return { keys: [], fields: {}, page: text.replace(/\n$/, '') }
  const fields = {}
  const keys = []
  let list = null
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item && list) {
      fields[list].push(unquote(item[1]))
      continue
    }
    const kv = /^([^\s:][^:]*):\s*(.*)$/.exec(line)
    if (!kv) continue
    keys.push(kv[1])
    list = null
    if (kv[2] === '') {
      fields[kv[1]] = []
      list = kv[1]
    } else fields[kv[1]] = unquote(kv[2])
  }
  return { keys, fields, page: text.slice(m[0].length).replace(/\n$/, '') }
}

function unquote(v) {
  v = v.trim()
  if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'")
  if (/^".*"$/.test(v)) return JSON.parse(v)
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map((s) => unquote(s)).filter(Boolean)
  return v
}

/** Every file under the folder, as paths relative to it (hidden ones included), sorted. */
export function files(vault) {
  const out = []
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(dir, e.name), r)
      else out.push(r)
    }
  }
  if (fs.existsSync(vault)) walk(vault, '')
  return out.sort()
}

/** Find the note file whose front matter id is `id`. */
export function pathOfId(vault, id) {
  return files(vault).find((f) => f.endsWith('.md') && !f.startsWith('.') && parse(read(vault, f)).fields.id === id) || null
}
