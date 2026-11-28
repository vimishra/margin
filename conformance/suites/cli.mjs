// margin-tasks, the command-line tool (section 19): the lists of section 12.4 for a fixed day, the JSON fields,
// narrowing, output forms and exit codes. Run against the command given with --cli.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { before, check, equal, expect, note, sameSet } from '../lib/harness.mjs'
import { addDays } from '../lib/vault.mjs'
import { LISTS, writeTaskFixture } from '../lib/tasks-fixture.mjs'

const S = 'Command-line tool'
// A Wednesday, so "this week" holds days on both sides of it.
const T = '2026-10-07'
let ctx

export function setupCli({ cli, scratch }) {
  const vault = path.join(scratch, 'cli-vault')
  fs.rmSync(vault, { recursive: true, force: true })
  const fx = writeTaskFixture(vault, T)
  ctx = { cli, vault, fx, home: path.join(scratch, 'home') }
  fs.mkdirSync(ctx.home, { recursive: true })
}

/** The command is given as one string; split it into the program and its first arguments. */
function cmd() {
  const words = ctx.cli.match(/"[^"]*"|'[^']*'|\S+/g).map((w) => w.replace(/^["']|["']$/g, ''))
  return { program: words[0], pre: words.slice(1) }
}
/** Run the tool; HOME is a scratch folder, so the desktop app's real saved folder is never read. */
function tool(args, env) {
  const { program, pre } = cmd()
  const r = spawnSync(program, [...pre, ...args], { encoding: 'utf8', env: { ...process.env, HOME: ctx.home, NO_COLOR: '1', ...env }, timeout: 30000 })
  if (r.error) throw new Error(`Could not run ${ctx.cli}: ${r.error.message}`)
  return r
}
function json(args) {
  const r = tool([...args, '--vault', ctx.vault, '--today', T, '--json'])
  expect(r.status === 0, `margin-tasks ${args.join(' ')} --json exited with ${r.status}: ${r.stderr.trim().slice(0, 400)}`)
  let out
  try {
    out = JSON.parse(r.stdout)
  } catch {
    throw new Error(`--json did not print JSON: ${r.stdout.slice(0, 300)}`)
  }
  // A list of tasks, or an object holding one.
  const list = Array.isArray(out) ? out : out.tasks || out.items || Object.values(out).find(Array.isArray)
  expect(Array.isArray(list), `--json should give a list of tasks, got ${r.stdout.slice(0, 200)}`)
  return list
}
const texts = (list) => list.map((t) => t.text)
const fixtureTexts = () => new Set([...ctx.fx.tasks.map((t) => t.text), ...ctx.fx.excluded.map((t) => t.text)])
const ours = (list) => texts(list).filter((t) => fixtureTexts().has(t))
const want = (list) => ctx.fx.tasks.filter((t) => t.lists.includes(list)).map((t) => t.text)
const byId = (id) => ctx.fx.tasks.find((t) => t.id === id)

for (const list of LISTS) {
  check(S, `the ${list} list holds exactly the tasks its rule describes`, list === 'week' || list === 'month' ? '12.4, 19' : '12.4', () => {
    const args = [list]
    if (list === 'week') args.push('--week-start', 'monday')
    const got = json(args)
    sameSet(ours(got), want(list), `${list} for ${T}`)
    for (const e of ctx.fx.excluded) expect(!texts(got).includes(e.text), `"${e.text}" is listed, but ${e.why}`)
  })
}

check(S, 'aliases: done is the logbook, nodate is undated', '19', () => {
  sameSet(ours(json(['done'])), want('logbook'), 'done')
  sameSet(ours(json(['nodate'])), want('undated'), 'nodate')
})

check(S, 'today is the default list', '19', () => {
  sameSet(ours(json([])), want('today'), 'no list given')
})

check(S, 'a task planned for yesterday is in Today and not in Overdue', '21', () => {
  expect(texts(json(['today'])).includes(byId('F').text), 'not in today')
  expect(!texts(json(['overdue'])).includes(byId('F').text), 'in overdue')
})

check(S, 'Today is ordered: a passed due date first, then higher priority', '12.4', () => {
  const got = ours(json(['today']))
  equal(got[0], byId('G').text, 'first in Today (the only passed due date)')
  // The rest all need attention today: the P1 one comes first among them.
  equal(got[1], byId('K').text, 'second in Today (the P1 among those for today)')
})

check(S, 'Upcoming is ordered by day', '12.4', () => {
  before(ours(json(['upcoming'])), byId('I').text, byId('B').text, 'upcoming')
})

check(S, 'the Logbook is ordered by day finished, latest first', '12.4', () => {
  before(ours(json(['logbook'])), byId('N').text, byId('M').text, 'logbook')
})

check(S, 'JSON has every field section 19 names', '19', () => {
  const got = json(['all'])
  const fields = ['text', 'done', 'cancelled', 'priority', 'tags', 'planned', 'someday', 'due', 'done_on', 'repeat', 'remind', 'overdue', 'in_today', 'in_inbox', 'note', 'notebook', 'note_type', 'note_tags', 'heading', 'path', 'relpath', 'line', 'raw']
  const missing = fields.filter((f) => !(f in got[0]))
  expect(!missing.length, `missing fields: ${missing.join(', ')}`)
})

const find = (list, id) => {
  const t = list.find((x) => x.text === byId(id).text)
  expect(t, `"${byId(id).text}" not listed`)
  return t
}
const priorityOf = (v) => (v === null || v === undefined || v === '' || v === 0 ? null : Number(String(v).replace(/^p/i, '')))

check(S, 'a task\'s fields: text without its seven details (tags stay), priority, dates, heading, note, place in the file', '12.1, 19', () => {
  const all = json(['all'])
  const g = find(all, 'G')
  equal(priorityOf(g.priority), 2, 'priority of "Due yesterday item P2"')
  equal(g.due, byId('G').due, 'due')
  equal(!!g.overdue, true, 'overdue')
  equal(!!g.in_today, true, 'in_today')
  equal(g.heading, 'Plan', 'heading')
  equal(g.note, 'Alpha', 'note')
  equal(g.notebook, 'Work', 'notebook')
  equal(g.relpath, 'Work/Alpha.md', 'relpath')
  equal(g.line, ctx.fx.at.G.line, 'line (1-based, in the file)')
  // raw is not defined further than its name: it must hold the line as written, from the text after the box on.
  expect(String(g.raw).includes('Due yesterday item @due('), `raw should hold the task as written, got ${JSON.stringify(g.raw)}`)
  const k = find(all, 'K')
  equal(k.planned, T, 'planned day of "Planned today urgent P1"')
  equal(priorityOf(k.priority), 1, 'its priority')
})

check(S, 'someday, cancelled, done, tags, repeat and reminder are read', '12.1, 12.3d, 19', () => {
  const all = json(['all'])
  const j = find(all, 'J')
  equal(!!j.someday, true, 'someday')
  equal(j.due, T, 'due of a Someday task')
  const n = find(all, 'N')
  equal([!!n.done, !!n.cancelled, n.done_on], [true, true, addDays(T, -1)], 'cancelled task: done, cancelled, done_on')
  const m = find(all, 'M')
  equal([!!m.done, !!m.cancelled, m.done_on], [true, false, addDays(T, -2)], 'ticked task: done, cancelled, done_on')
  const l = find(all, 'L')
  expect((l.tags || []).map((t) => t.replace(/^#/, '')).includes('alpha/beta'), `tags of "Nested tag item #alpha/beta": ${JSON.stringify(l.tags)}`)
  equal(priorityOf(l.priority), 3, 'lower-case p3')
  const r = find(all, 'R')
  equal(r.repeat, 'weekly', 'repeat')
  equal(r.remind, byId('R').remind, 'reminder (hour padded to two digits)')
  const a = find(all, 'A')
  equal(!!a.in_inbox, true, 'in_inbox of a task in the Inbox note')
  equal(!!find(all, 'E').in_inbox, false, 'in_inbox of a task in another note of the Inbox notebook')
})

check(S, '--tag matches nested tags', '19', () => {
  sameSet(ours(json(['open', '--tag', 'alpha'])), [byId('L').text], '--tag alpha')
})

check(S, '--priority is that level or higher; --exact-priority only that level', '19', () => {
  sameSet(ours(json(['open', '--priority', 'p2'])), ['G', 'K', 'I'].map((i) => byId(i).text), '--priority p2')
  sameSet(ours(json(['open', '--priority', 'p2', '--exact-priority'])), [byId('G').text], '--priority p2 --exact-priority')
})

check(S, '--notebook, --note and --source narrow by where a task is', '19', () => {
  sameSet(ours(json(['open', '--notebook', 'Inbox'])), ['A', 'B', 'C', 'D', 'E'].map((i) => byId(i).text), '--notebook Inbox')
  sameSet(ours(json(['open', '--note', 'Alph'])), ctx.fx.tasks.filter((t) => t.note === 'Alpha' && !t.done).map((t) => t.text), '--note Alph')
  sameSet(ours(json(['open', '--source', 'daily'])), [byId('S').text], '--source daily')
})

check(S, 'date narrowing understands YYYY-MM-DD, tomorrow and +N', '19', () => {
  sameSet(ours(json(['open', '--due-before', T])), [byId('G').text], `--due-before ${T}`)
  sameSet(ours(json(['open', '--planned-on', 'tomorrow'])), [byId('I').text], '--planned-on tomorrow')
  sameSet(ours(json(['open', '--planned-on', '+2'])), [byId('B').text], '--planned-on +2')
  sameSet(ours(json(['open', '--has-due'])), ['C', 'G', 'J', 'H'].map((i) => byId(i).text), '--has-due')
})

check(S, '--count prints the number of tasks', '19', () => {
  const r = tool(['today', '--vault', ctx.vault, '--today', T, '--count'])
  equal(r.status, 0, 'exit status')
  equal(r.stdout.trim(), String(want('today').length), 'count of today')
})

check(S, '--paths prints path:line: [ ] task', '19', () => {
  const r = tool(['overdue', '--vault', ctx.vault, '--today', T, '--paths'])
  equal(r.status, 0, 'exit status')
  const line = r.stdout.trim().split('\n')[0] || ''
  expect(new RegExp(`Alpha\\.md:${ctx.fx.at.G.line}: \\[ \\] `).test(line), `expected "…Work/Alpha.md:${ctx.fx.at.G.line}: [ ] …", got ${JSON.stringify(line)}`)
})

check(S, '--csv prints a header and a row per task', '19', () => {
  const r = tool(['upcoming', '--vault', ctx.vault, '--today', T, '--csv'])
  equal(r.status, 0, 'exit status')
  const rows = r.stdout.trim().split(/\r?\n/)
  expect(/text/.test(rows[0]), `the first line should be a header naming the fields, got ${JSON.stringify(rows[0])}`)
  equal(rows.length - 1, want('upcoming').length, 'rows')
})

check(S, 'the plain listing shows the tasks without colour codes when piped', '19', () => {
  const r = tool(['today', '--vault', ctx.vault, '--today', T])
  equal(r.status, 0, 'exit status')
  for (const t of want('today')) expect(r.stdout.includes(t), `"${t}" missing from the plain listing`)
  expect(!/\x1b\[/.test(r.stdout), 'colour codes in output that is not a terminal')
})

check(S, '--limit, --sort priority and --reverse', '19', () => {
  equal(json(['open', '--limit', '2']).length, 2, '--limit 2')
  const p = json(['open', '--sort', 'priority']).map((t) => priorityOf(t.priority))
  equal(p[0], 1, 'first priority with --sort priority')
  const r = ours(json(['upcoming', '--reverse']))
  before(r, byId('B').text, byId('I').text, 'upcoming --reverse')
})

check(S, 'the folder can come from MARGIN_VAULT', '19', () => {
  const r = tool(['today', '--today', T, '--json'], { MARGIN_VAULT: ctx.vault })
  equal(r.status, 0, `exit status (${r.stderr.trim().slice(0, 200)})`)
  sameSet(JSON.parse(r.stdout).map((t) => t.text).filter((t) => fixtureTexts().has(t)), want('today'), 'today via MARGIN_VAULT')
})

check(S, 'exit codes: 1 for a folder that cannot be read, 2 for a bad argument', '19', () => {
  equal(tool(['today', '--vault', path.join(ctx.vault, 'no such folder')]).status, 1, 'missing folder')
  equal(tool(['no-such-list', '--vault', ctx.vault]).status, 2, 'unknown list')
  equal(tool(['today', '--vault', ctx.vault, '--priority', 'p9']).status, 2, 'bad --priority')
})

check(S, 'it never writes to the notes folder', '19', () => {
  const snapshot = () => fs.readdirSync(ctx.vault, { recursive: true }).sort().map((f) => {
    const p = path.join(ctx.vault, f)
    return fs.statSync(p).isFile() ? `${f}:${fs.statSync(p).mtimeMs}` : f
  })
  const a = snapshot()
  for (const l of LISTS) tool([l, '--vault', ctx.vault, '--today', T, '--json'])
  equal(snapshot(), a, 'files after running every list')
})

check(S, '--version and --help answer', '19', () => {
  equal(tool(['--version']).status, 0, '--version exit status')
  const h = tool(['--help'])
  equal(h.status, 0, '--help exit status')
  note(h.stdout.split('\n')[0])
})
