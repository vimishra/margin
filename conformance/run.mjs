#!/usr/bin/env node
// Margin conformance tests: checks any build of Margin against the behaviour its specification describes, using only
// what the specification fixes (the files, the browser version's addresses and keys, the command-line tool). See
// README.md. Needs Node 22 or later and Chrome or Chromium; installs nothing.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runAll, writeReport } from './lib/harness.mjs'
import { setupCli } from './suites/cli.mjs'

const HELP = `usage: node conformance/run.mjs [options]

  --web "COMMAND"    starts the build's browser version (run in --cwd, with VAULT_DIR and PORT set)
  --cli "COMMAND"    runs the build's margin-tasks (arguments are added after it)
  --cwd DIR          where to run the commands (default: the current folder)
  --port N           the browser version's port (default 4321, as the specification says)
  --only LIST        suites to run, comma-separated: cli,files,editor,tasks,capture,app,speed,look
  --grep TEXT        only checks whose name contains TEXT
  --out DIR          where the report goes (default ./conformance-report)
  --name TEXT        a name for the build, shown in the report
  --keep             keep the scratch folders afterwards

Example, for this repository:
  node conformance/run.mjs --web "target/release/margin-web" --cli "python3 tools/margin_tasks.py"
`

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP)
  process.exit(0)
}
const cwd = path.resolve(opt('cwd', process.cwd()))
const web = opt('web')
const cli = opt('cli')
const port = Number(opt('port', 4321))
const out = path.resolve(opt('out', 'conformance-report'))
const name = opt('name', path.basename(cwd))
const allSuites = ['cli', 'files', 'editor', 'tasks', 'capture', 'app', 'speed', 'look']
const only = (opt('only') || allSuites.join(',')).split(',').map((s) => s.trim())
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-conformance-'))

const SUITE_NAMES = {
  cli: 'Command-line tool',
  files: 'Files',
  editor: 'Editor and tasks in a note',
  tasks: 'Task lists in the app',
  capture: 'Capture, daily notes and new notes',
  app: 'App',
  speed: 'Speed',
  look: 'Look',
}

const ctx = { cwd, web, cli: cli ? cli.replace(/^(\S+)/, (p) => (fs.existsSync(path.resolve(cwd, p)) ? path.resolve(cwd, p) : p)) : null, port, scratch, out, shots: [], timings: [] }
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const webSuites = []
const chosen = only.filter((s) => {
  if (s === 'cli') return !!cli || (console.log('Skipping the command-line suite: no --cli given.'), false)
  if (!web) return console.log(`Skipping ${s}: no --web given.`), false
  return true
})
const loaded = {}
for (const s of chosen) {
  if (s === 'cli') continue
  const mod = await import(`./suites/${s}.mjs`)
  loaded[SUITE_NAMES[s]] = mod
  webSuites.push(s)
}

const started = Date.now()
const results = await runAll({
  suites: chosen.map((s) => SUITE_NAMES[s]),
  filter: opt('grep'),
  log: (l) => console.log(l),
  hooks: {
    setup: async (suite) => {
      if (suite === SUITE_NAMES.cli) return setupCli(ctx)
      await loaded[suite].setup?.(ctx)
    },
    teardown: async (suite) => {
      if (suite !== SUITE_NAMES.cli) await loaded[suite].teardown?.(ctx)
    },
    before: async (c) => loaded[c.suite]?.beforeEach?.(ctx, c),
    onFail: async (c) => loaded[c.suite]?.onFail?.(ctx, c),
  },
})

const passed = results.filter((r) => r.status === 'pass').length
writeReport(out, {
  title: `Margin conformance: ${name}`,
  results,
  timings: ctx.timings,
  shots: ctx.shots,
  meta: `${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${os.platform()} ${os.arch()} · ${Math.round((Date.now() - started) / 1000)} s · web: ${web || '(none)'} · cli: ${cli || '(none)'}`,
})
console.log(`\n${passed} of ${results.length} checks pass. Report: ${path.join(out, 'report.html')}`)
if (!args.includes('--keep')) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
else console.log(`Scratch folders kept in ${scratch}`)
process.exit(passed === results.length ? 0 : 1)
