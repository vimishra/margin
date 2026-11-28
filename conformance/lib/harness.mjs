// Registering checks, running them, and the report. A check names the section of the specification it tests, so a
// failure points at the requirement, not at anybody's code.
import fs from 'node:fs'
import path from 'node:path'

const checks = []
let current = null

/** A check: `section` is the specification's section (e.g. "12.4"), `fn` throws (through `expect`) when it fails. */
export function check(suite, name, section, fn, opts = {}) {
  checks.push({ suite, name, section, fn, slow: !!opts.slow, results: [] })
}

export class Failure extends Error {}

/** Note something about the running check (shown under it in the report). */
export function note(text) {
  current?.notes.push(String(text))
}

export function expect(cond, message) {
  if (!cond) throw new Failure(message)
}

const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v, null, 0))

export function equal(actual, wanted, what) {
  const a = JSON.stringify(actual)
  const w = JSON.stringify(wanted)
  if (a !== w) throw new Failure(`${what}: expected ${show(wanted)}, got ${show(actual)}`)
}

/** Two lists hold the same items, in any order. */
export function sameSet(actual, wanted, what) {
  const a = [...actual].sort()
  const w = [...wanted].sort()
  const missing = w.filter((x) => !a.includes(x))
  const extra = a.filter((x) => !w.includes(x))
  if (missing.length || extra.length) throw new Failure(`${what}: ${missing.length ? `missing ${show(missing)}` : ''}${missing.length && extra.length ? '; ' : ''}${extra.length ? `not expected ${show(extra)}` : ''}`)
}

/** `first` comes before `second` in `list`. */
export function before(list, first, second, what) {
  const i = list.indexOf(first)
  const j = list.indexOf(second)
  expect(i >= 0 && j >= 0, `${what}: both ${show(first)} and ${show(second)} should be listed, got ${show(list)}`)
  expect(i < j, `${what}: ${show(first)} should come before ${show(second)}, got ${show(list)}`)
}

/** Wait until `fn` returns something truthy (polling), or fail with `message`. */
export async function until(fn, message, timeout = 5000, every = 100) {
  const end = Date.now() + timeout
  let last
  for (;;) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e
    }
    if (Date.now() > end) throw new Failure(`${message}${last instanceof Error ? ` (${last.message})` : ''}`)
    await new Promise((r) => setTimeout(r, every))
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Run the checks of the chosen suites, in order. `setup(suite)` and `teardown(suite)` wrap each suite. */
export async function runAll({ suites, filter, hooks, log }) {
  const chosen = checks.filter((c) => suites.includes(c.suite) && (!filter || `${c.suite} ${c.name}`.toLowerCase().includes(filter.toLowerCase())))
  let suite = null
  for (const c of chosen) {
    if (c.suite !== suite) {
      if (suite) await hooks.teardown?.(suite)
      suite = c.suite
      log(`\n${suite}`)
      try {
        await hooks.setup?.(suite)
      } catch (e) {
        // A suite that cannot start fails every one of its checks, saying why once.
        for (const d of chosen.filter((x) => x.suite === suite)) Object.assign(d, { status: 'error', error: `Could not start: ${e.message}`, notes: [], ms: 0 })
        log(`  ✗ could not start: ${e.message}`)
        suite = null
        continue
      }
    }
    if (c.status === 'error') continue
    current = c
    c.notes = []
    const t0 = performance.now()
    try {
      await hooks.before?.(c)
      await c.fn()
      c.status = 'pass'
    } catch (e) {
      c.status = e instanceof Failure ? 'fail' : 'error'
      c.error = e instanceof Failure ? e.message : `${e.message}\n${(e.stack || '').split('\n').slice(1, 4).join('\n')}`
      await hooks.onFail?.(c)
    }
    c.ms = Math.round(performance.now() - t0)
    current = null
    log(`  ${c.status === 'pass' ? '✓' : '✗'} ${c.name}  [§${c.section}]${c.status === 'pass' ? '' : `\n      ${c.error.split('\n').join('\n      ')}`}`)
  }
  if (suite) await hooks.teardown?.(suite)
  return chosen
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** The report: a summary per suite, every check with its section, failures in full, timings and screenshots. */
export function writeReport(dir, { title, results, timings, shots, meta }) {
  fs.mkdirSync(dir, { recursive: true })
  const bySuite = {}
  for (const r of results) (bySuite[r.suite] ??= []).push(r)
  const count = (rs, s) => rs.filter((r) => r.status === s).length
  const rows = Object.entries(bySuite)
    .map(([suite, rs]) => {
      const items = rs
        .map(
          (r) => `<tr class="${r.status}"><td>${r.status === 'pass' ? '✓' : '✗'}</td><td>${esc(r.name)}${r.error ? `<pre>${esc(r.error)}</pre>` : ''}${r.notes?.length ? `<div class="note">${r.notes.map(esc).join('<br>')}</div>` : ''}${r.shot ? `<div><img src="${esc(r.shot)}" loading="lazy"></div>` : ''}</td><td>§${esc(r.section)}</td><td>${r.ms ?? ''} ms</td></tr>`,
        )
        .join('')
      return `<h2>${esc(suite)} <small>${count(rs, 'pass')} of ${rs.length} pass</small></h2><table>${items}</table>`
    })
    .join('')
  const timingRows = (timings || []).map((t) => `<tr class="${t.within === false ? 'fail' : 'pass'}"><td>${esc(t.what)}</td><td>${esc(t.value)}</td><td>${esc(t.budget || '')}</td></tr>`).join('')
  const shotItems = (shots || []).map((s) => `<figure><img src="${esc(s.file)}" loading="lazy"><figcaption>${esc(s.caption)}</figcaption></figure>`).join('')
  const total = results.length
  const passed = count(results, 'pass')
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--bg:#fbfbfc;--fg:#1d1d1f;--muted:#6e6e73;--line:#e3e3e8;--ok:#1a7f37;--bad:#c62828}
@media (prefers-color-scheme:dark){:root{--bg:#151517;--fg:#ececf0;--muted:#9a9aa2;--line:#2c2c31;--ok:#5ac878;--bad:#ff6b6b}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:1100px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px}small{color:var(--muted);font-weight:400}
table{width:100%;border-collapse:collapse}td{border-top:1px solid var(--line);padding:6px 8px;vertical-align:top}
td:first-child{width:18px}td:nth-child(3),td:nth-child(4){white-space:nowrap;color:var(--muted);width:1%}
tr.pass td:first-child{color:var(--ok)}tr.fail td:first-child,tr.error td:first-child{color:var(--bad)}
pre{white-space:pre-wrap;margin:4px 0 0;color:var(--bad);font-size:12.5px}.note{color:var(--muted);font-size:12.5px}
img{max-width:100%;border:1px solid var(--line);border-radius:6px;margin-top:6px}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}figure{margin:0}figcaption{color:var(--muted);font-size:12.5px}
.big{font-size:28px;font-weight:600}
</style></head><body>
<h1>${esc(title)}</h1><div class="note">${esc(meta || '')}</div>
<p class="big">${passed} of ${total} checks pass</p>
${timingRows ? `<h2>Speed <small>measured on this computer; budgets from the specification's brief</small></h2><table>${timingRows}</table>` : ''}
${rows}
${shotItems ? `<h2>Screens <small>for comparing the look by eye</small></h2><div class="shots">${shotItems}</div>` : ''}
</body></html>`
  fs.writeFileSync(path.join(dir, 'report.html'), html)
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ title, meta, results: results.map(({ fn, ...r }) => r), timings }, null, 2))
}
