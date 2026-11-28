// Speed on a large notes folder, as the brief asks: 2,000 notes (about 20 MB, 5,000 tasks, 300 daily notes, a few of
// 5,000+ lines). Measured in the browser version on this computer; the numbers go in the report against the
// brief's budgets. A check fails only when a measurement is far over its budget (three times), since a browser
// driven from outside adds a little time of its own; the report shows the plain numbers.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { check, expect, note, sleep, until } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { addDays, note as noteFile, today, write } from '../lib/vault.mjs'

const S = 'Speed'
let w
let ctxRef
const T = today()

const WORDS = 'meeting budget roadmap design review customer launch planning research hiring quarterly metrics partner contract feedback onboarding pricing analytics security migration'.split(' ')

/** A deterministic large folder (the same every run). */
function fillLarge(vault) {
  let seed = 42
  const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2147483648)
  const word = () => WORDS[Math.floor(rand() * WORDS.length)]
  const sentence = (n) => Array.from({ length: n }, word).join(' ')
  const stamp = { created: '2025-06-01T09:00:00.000Z', updated: '2025-06-01T09:00:00.000Z' }
  let tasks = 0
  for (let i = 0; i < 2000; i++) {
    const id = `perf${String(i).padStart(6, '0')}`
    const daily = i < 300
    const big = i >= 300 && i < 304
    const lines = [`Marker ${id} start.`, '']
    const sections = big ? 420 : 4
    for (let s = 0; s < sections; s++) {
      lines.push(`## ${sentence(3)}`, '')
      for (let p = 0; p < (big ? 6 : 12); p++) lines.push(sentence(18 + Math.floor(rand() * 12)))
      lines.push('')
      for (let k = 0; k < (big ? 2 : rand() < 0.25 ? 1 : 0); k++) {
        const r = rand()
        const detail = r < 0.2 ? ` >${addDays(T, Math.floor(rand() * 20) - 5)}` : r < 0.35 ? ` @due(${addDays(T, Math.floor(rand() * 30) - 10)})` : r < 0.45 ? ' P1' : ''
        lines.push(`- [${rand() < 0.3 ? 'x' : ' '}] ${sentence(5)}${detail}`)
        tasks++
      }
      lines.push('')
    }
    const rel = daily ? `Daily/${addDays(T, -i - 1)}.md` : `${['Work', 'Personal', 'Projects/Alpha', 'Projects/Beta', 'Reference'][i % 5]}/Note ${i}.md`
    write(vault, rel, noteFile({ id, ...(daily ? { type: 'daily' } : {}), ...stamp }, lines.join('\n')))
  }
  return tasks
}

export async function setup(ctx) {
  ctxRef = ctx
  let tasks = 0
  w = await Web.start(ctx, 'speed', (v) => {
    tasks = fillLarge(v)
  })
  const bytes = (await import('node:fs')).readdirSync(w.vault, { recursive: true }).reduce((n, f) => {
    try {
      return n + (fs.statSync(`${w.vault}/${f}`).isFile() ? fs.statSync(`${w.vault}/${f}`).size : 0)
    } catch {
      return n
    }
  }, 0)
  ctx.timings.push({ what: 'The test folder', value: `2,000 notes, ${tasks} tasks, ${(bytes / 1048576).toFixed(1)} MB, 300 daily notes, 4 notes of 5,000+ lines` })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

function record(what, ms, budget) {
  const value = `${ms.toFixed(0)} ms`
  ctxRef.timings.push({ what, value, budget: budget ? `${budget} ms or less` : '', within: budget ? ms <= budget : undefined })
  note(`${what}: ${value}${budget ? ` (budget ${budget} ms)` : ''}`)
  if (budget) expect(ms <= budget * 3, `${what} took ${value}, far over the budget of ${budget} ms`)
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

check(S, 'loading the app to an editable note (2,000 notes)', 'brief', async () => {
  await w.browser.goto('about:blank')
  const t0 = performance.now()
  await w.browser.goto(`${w.url}/#/note/perf000500`)
  await until(() => w.browser.eval(`[...document.querySelectorAll('[contenteditable="true"], textarea')].some((e) => (e.innerText || e.value || '').includes('Marker perf000500'))`), 'the note never became editable', 30000, 20)
  record('Load to an editable note (browser version)', performance.now() - t0, 1500)
})

check(S, 'opening another note, including a 5,000-line one', 'brief', async () => {
  const times = []
  for (const id of ['perf000301', 'perf000777', 'perf001234', 'perf000302', 'perf001999', 'perf000303', 'perf000042']) {
    const ms = await w.browser.eval(`new Promise((resolve) => {
      const t0 = performance.now()
      location.hash = '#/note/${id}'
      const look = () => [...document.querySelectorAll('[contenteditable="true"], textarea')].some((e) => (e.textContent || e.value || '').includes('Marker ${id}'))
      const tick = () => (look() ? resolve(performance.now() - t0) : performance.now() - t0 > 5000 ? resolve(99999) : requestAnimationFrame(tick))
      tick()
    })`)
    times.push(ms)
  }
  note(`each: ${times.map((t) => t.toFixed(0)).join(', ')} ms`)
  record('Opening a note (median of 7; 3 are 5,000+ lines)', median(times), 50)
  record('Opening a 5,000+ line note (slowest)', Math.max(times[0], times[3], times[5]), 50)
})

check(S, 'typing in a 5,000-line note', 'brief', async () => {
  await w.route('#/note/perf000301')
  await w.cursorAfter('Marker perf000301 start.')
  const times = []
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now()
    await w.browser.send('Input.insertText', { text: 'k' })
    await w.browser.eval('new Promise((r) => requestAnimationFrame(() => r()))')
    times.push(performance.now() - t0)
  }
  // The same round trip with nothing typed: what the measuring itself costs.
  const idle = []
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now()
    await w.browser.eval('new Promise((r) => requestAnimationFrame(() => r()))')
    idle.push(performance.now() - t0)
  }
  record('Typing: key to the next frame, less the cost of measuring (median of 25)', Math.max(0, median(times) - median(idle)), 16)
})

check(S, 'search results as you type', 'brief', async () => {
  await w.route('#/home')
  await sleep(300)
  await w.press('Mod+k')
  await sleep(300)
  const times = []
  for (const ch of 'perf001500') {
    const t0 = performance.now()
    await w.browser.send('Input.insertText', { text: ch })
    await w.browser.eval('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))')
    times.push(performance.now() - t0)
  }
  await w.waitText('Note 1500', 'searching for the marker did not find its note')
  await w.press('Escape')
  record('Search: per keystroke to results on screen (median)', median(times), 50)
})

check(S, 'task lists over 5,000 tasks', 'brief', async () => {
  const times = []
  for (const list of ['today', 'upcoming', 'anytime', 'today', 'anytime']) {
    const ms = await w.browser.eval(`new Promise((resolve) => {
      const before = document.body.innerText.length
      const t0 = performance.now()
      location.hash = '#/tasks/${list}'
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t0)))
    })`)
    times.push(ms)
  }
  record('Switching task lists (median, to the second frame)', median(times), 30)
})

check(S, 'memory with the large folder open', 'brief', async () => {
  await w.browser.send('Performance.enable')
  const { metrics } = await w.browser.send('Performance.getMetrics')
  const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value || 0
  ctxRef.timings.push({ what: 'Page memory (JavaScript heap in use)', value: `${(heap / 1048576).toFixed(0)} MB` })
  let server = ''
  try {
    const r = spawnSync('ps', ['-o', 'rss=', '-g', String(w.app.proc.pid)], { encoding: 'utf8' })
    const kb = r.stdout.split('\n').map(Number).filter(Boolean).reduce((a, b) => a + b, 0)
    if (kb) server = `${(kb / 1024).toFixed(0)} MB`
  } catch {}
  if (server) ctxRef.timings.push({ what: 'Server memory (resident, its whole process group)', value: server })
  note(`heap ${(heap / 1048576).toFixed(0)} MB${server ? `, server ${server}` : ''}`)
})

check(S, 'the command-line tool over 2,000 notes', '19', async () => {
  if (!ctxRef.cli) return note('No --cli given.')
  const words = ctxRef.cli.match(/"[^"]*"|'[^']*'|\S+/g).map((x) => x.replace(/^["']|["']$/g, ''))
  const t0 = performance.now()
  const r = spawnSync(words[0], [...words.slice(1), 'open', '--vault', w.vault, '--count'], { encoding: 'utf8' })
  const ms = performance.now() - t0
  expect(r.status === 0, `it failed: ${r.stderr.slice(0, 200)}`)
  ctxRef.timings.push({ what: `margin-tasks open --count (${r.stdout.trim()} tasks)`, value: `${ms.toFixed(0)} ms` })
})
