// The task lists as the app shows them (sections 12.4 and 12.5), for the real today, and the same lists from the
// command-line tool when one is given (section 21: "the command-line tool gives the same lists as the app").
import { spawnSync } from 'node:child_process'
import { check, equal, expect, note, sleep, until } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { read, today } from '../lib/vault.mjs'
import { writeTaskFixture } from '../lib/tasks-fixture.mjs'

const S = 'Task lists in the app'
let w
let fx
let T

export async function setup(ctx) {
  T = today()
  w = await Web.start(ctx, 'tasks', (v) => {
    fx = writeTaskFixture(v, T)
  })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

/** The fixture's task texts on the screen now (by visible text, so any layout will do). */
async function shown() {
  const t = await w.text()
  return fx.tasks.filter((x) => t.includes(x.text)).map((x) => x.text)
}
const want = (list) => fx.tasks.filter((t) => t.lists.includes(list)).map((t) => t.text)

/** Show a list by clicking its name (the sidebar's entry or the Tasks view's chip, sections 4.2 and 12.5). */
async function showList(name) {
  await w.route('#/tasks')
  await sleep(200)
  expect(await w.browser.clickMatching(`^${name}(\\s+\\d+)?$`, { controls: true, first: true }), `nothing named "${name}" to click`)
  await sleep(400)
}

for (const [list, name] of [['inbox', 'Inbox'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['anytime', 'Anytime'], ['someday', 'Someday'], ['logbook', 'Logbook']]) {
  check(S, `the ${name} list shows exactly its tasks`, '12.4, 21', async () => {
    await showList(name)
    const expected = want(list)
    // The Logbook may show only recent days or need its section opened; the open lists must be complete.
    await until(async () => {
      const s = await shown()
      return expected.every((t) => s.includes(t))
    }, `not every task of ${list} appeared`, 5000).catch(() => {})
    const s = await shown()
    const missing = expected.filter((t) => !s.includes(t))
    const extra = s.filter((t) => !expected.includes(t))
    expect(!missing.length && !extra.length, `${list}: ${missing.length ? `missing ${JSON.stringify(missing)}` : ''}${extra.length ? ` not expected ${JSON.stringify(extra)}` : ''}`)
    const t = await w.text()
    for (const e of fx.excluded) expect(!t.includes(e.text), `"${e.text}" is shown, but ${e.why}`)
  })
}

check(S, 'a task planned for yesterday is in Today and not in Overdue', '21', async () => {
  await showList('Today')
  await w.waitText('Planned yesterday item', 'not in Today')
  await showList('Overdue')
  await w.waitText('Due yesterday item', 'the overdue list did not show')
  expect(!(await w.text()).includes('Planned yesterday item'), 'it is in Overdue')
})

check(S, 'the app and the command-line tool give the same lists', '21', async () => {
  if (!w.ctx.cli) {
    note('No --cli given: not compared.')
    return
  }
  const words = w.ctx.cli.match(/"[^"]*"|'[^']*'|\S+/g).map((x) => x.replace(/^["']|["']$/g, ''))
  const fixtureTexts = new Set(fx.tasks.map((t) => t.text))
  for (const list of ['inbox', 'today', 'upcoming', 'anytime', 'someday']) {
    const r = spawnSync(words[0], [...words.slice(1), list, '--vault', w.vault, '--json'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
    expect(r.status === 0, `margin-tasks ${list} failed: ${r.stderr.slice(0, 300)}`)
    const out = JSON.parse(r.stdout)
    const cliList = (Array.isArray(out) ? out : out.tasks).map((t) => t.text).filter((t) => fixtureTexts.has(t)).sort()
    await showList(list[0].toUpperCase() + list.slice(1))
    equal((await shown()).sort(), cliList, `${list}: the app (left of "got") against the tool`)
  }
})

check(S, 'the Tasks view works from the keyboard: Alt+I, 1 for Inbox, ↓ to a row, x ticks it', '12.5, 16.1, 21', async () => {
  await w.route('#/home')
  await sleep(300)
  await w.browser.eval('document.activeElement && document.activeElement.blur && document.activeElement.blur(); true')
  await w.press('Alt+i')
  await sleep(400)
  await w.press('1')
  await w.waitText('Inbox plain errand', 'Alt+I then 1 did not show the Inbox list')
  expect(!(await w.text()).includes('Planned yesterday item'), 'the Inbox list is not the one shown')
  await w.press('ArrowDown')
  await sleep(200)
  await w.press('x')
  const ticked = await until(() => {
    const t = read(w.vault, 'Inbox/Inbox.md')
    return /- \[x\] /.test(t) ? t : null
  }, 'pressing x in the Tasks view ticked nothing in the Inbox note', 4000)
  expect(ticked.includes(`@done(${T})`), 'the tick has no @done(today)')
})

check(S, 'the list chips have number keys: 3 shows Upcoming', '12.5', async () => {
  await w.route('#/home')
  await sleep(300)
  await w.press('Alt+i')
  await sleep(400)
  await w.press('3')
  await w.waitText('Planned tomorrow item', 'pressing 3 did not show Upcoming', 3000)
  expect(!(await w.text()).includes('Planned yesterday item'), 'more than Upcoming is shown')
})
