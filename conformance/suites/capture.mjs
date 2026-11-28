// Quick capture, quick task, daily notes and new notes (sections 9.1, 9.2, 11.1, 16.1), checked in the files.
import { check, expect, sleep, until } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { addDays, exists, files, note, read, today, write } from '../lib/vault.mjs'

const S = 'Capture, daily notes and new notes'
let w
let T

export async function setup(ctx) {
  T = today()
  w = await Web.start(ctx, 'capture', (v) => {
    const y = addDays(T, -1)
    write(v, `Daily/${y}.md`, note({ id: 'fxyesterda', type: 'daily', created: `${y}T08:00:00.000Z`, updated: `${y}T08:00:00.000Z` }, `## Top 3 for yesterday\n\n- [ ] Unfinished top item\n- [x] Finished top item @done(${y})\n\n## Log\n\n- `))
    write(v, 'Somewhere.md', note({ id: 'fxsomewher', created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z' }, 'A note to start from.'))
  })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

const daily = () => `Daily/${T}.md`

check(S, "Alt+D opens today's daily note, made from the template with its placeholders filled", '9.1, 21', async () => {
  await w.route('#/home')
  await sleep(300)
  await w.press('Alt+d')
  await w.waitFile(daily(), (t) => /##\s*Top 3/i.test(t) && /##\s*Log/i.test(t), `expected Daily/${T}.md with the built-in template's "Top 3" and "Log" headings`)
  expect(!read(w.vault, daily()).includes('{{'), 'a {{placeholder}} was left unfilled')
})

check(S, "unticked Top 3 items move to the next day's note when it is created", '9.2, 21', async () => {
  await w.waitFile(daily(), (t) => t.includes('Unfinished top item'), 'the unfinished Top 3 item was not carried to today')
  expect(!read(w.vault, daily()).includes('Finished top item'), 'a ticked Top 3 item was carried too')
})

check(S, "Quick capture adds the text to today's daily note", '11.1, 21', async () => {
  await w.openNote('fxsomewher', 'A note to start from')
  await w.press('Alt+c')
  await sleep(400)
  expect(await w.browser.editing(), 'Alt+C did not open a box to type in')
  await w.type('Captured by the conformance test')
  await w.press('Enter')
  // On the page as "- **time** : text", or as a card when today's note is a canvas (daily notes open on the
  // canvas by default, section 9.1).
  await w.waitFile(daily(), (t) => /^- .*Captured by the conformance test\s*$/m.test(t) || /<!-- card [^>]*-->\n[^]*?Captured by the conformance test[^]*?<!-- \/card -->/.test(t), 'expected a "- … Captured by the conformance test" line, or a canvas card with the text, in today\'s note')
})

check(S, 'Quick capture keeps a typed task a task, with no time', '11.1, 21', async () => {
  await w.press('Alt+c')
  await sleep(400)
  await w.type('- [ ] Captured task item')
  await w.press('Enter')
  await w.waitFile(daily(), (t) => /^- \[ \] Captured task item\s*$/m.test(t), 'expected the line "- [ ] Captured task item"')
})

check(S, 'Quick task adds a task to the Inbox note, turning date words into a date', '11.1, 21', async () => {
  await w.press('Alt+Shift+c')
  await sleep(400)
  expect(await w.browser.editing(), 'Alt+Shift+C did not open a box to type in')
  await w.type('Call the bank >tomorrow')
  await sleep(300)
  await w.press('Escape')
  // Escape closes a suggestion list first; the box itself must still be open.
  if (!(await w.browser.editing())) {
    await w.press('Alt+Shift+c')
    await sleep(300)
    await w.type('Call the bank >tomorrow')
  }
  await w.press('Enter')
  await until(() => exists(w.vault, 'Inbox/Inbox.md'), 'no Inbox/Inbox.md was made', 4000)
  await w.waitFile('Inbox/Inbox.md', (t) => t.includes(`- [ ] Call the bank >${addDays(T, 1)}`), `expected "- [ ] Call the bank >${addDays(T, 1)}" in Inbox/Inbox.md`)
})

check(S, 'Alt+N makes a new note file and puts the cursor in it', '8, 16.1', async () => {
  const before = files(w.vault).filter((f) => f.endsWith('.md')).length
  await w.press('Alt+n')
  await until(() => files(w.vault).filter((f) => f.endsWith('.md')).length === before + 1, 'Alt+N made no new file', 4000)
  await sleep(300)
  expect(await w.browser.editing(), 'the new note does not have the keyboard')
})
