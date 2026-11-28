// The editor, checked by what lands in the file: task keys (sections 12.2, 12.3, 12.3b, 12.3d), list keys (5.5),
// live preview (5.4) and link completion (5.11). Keys are the browser column of section 16.1.
import { check, equal, expect, sleep } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { addDays, note, read, today, write } from '../lib/vault.mjs'

const S = 'Editor and tasks in a note'
let w
let T
const stamp = { created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z' }
const page = (rel) => read(w.vault, rel)

export async function setup(ctx) {
  T = today()
  w = await Web.start(ctx, 'editor', (v) => {
    write(v, 'Tick.md', note({ id: 'fxtick0001', ...stamp }, '- [ ] Tick this task'))
    write(v, 'Sink.md', note({ id: 'fxsink0001', ...stamp }, '- [ ] Sink first\n- [ ] Sink second\n- [ ] Sink third\n\nAfter the list.'))
    write(v, 'Repeat.md', note({ id: 'fxrepeat01', ...stamp }, `- [ ] Water the plants @repeat(weekly) @due(${T})\n  - a note under it`))
    write(v, 'Cancel.md', note({ id: 'fxcancel01', ...stamp }, '- [ ] Cancel this task'))
    write(v, 'Priority.md', note({ id: 'fxprio0001', ...stamp }, '- [ ] Prioritise this task'))
    write(v, 'Today.md', note({ id: 'fxtoday001', ...stamp }, '- [ ] Do this today'))
    write(v, 'Preview.md', note({ id: 'fxpreview1', ...stamp }, 'Some **bold words** here and a [[Tick]] link.\n\nSecond paragraph line.'))
    write(v, 'Lists.md', note({ id: 'fxlists001', ...stamp }, '- Parent item\n- Child item\n- Last item'))
    write(v, 'Move.md', note({ id: 'fxmove0001', ...stamp }, '- Alpha row\n- Beta row\n- Gamma row'))
    write(v, 'Link target.md', note({ id: 'fxtarget01', ...stamp }, 'The note links point at.'))
    write(v, 'Write links.md', note({ id: 'fxwrite001', ...stamp }, 'Start here.'))
    write(v, 'Undo.md', note({ id: 'fxundo0001', ...stamp }, 'Undo base.'))
  })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

check(S, 'Mod+Enter ticks a task and writes @done(today); again unticks it', '12.3, 21', async () => {
  await w.openNote('fxtick0001', 'Tick this task', 'Tick this task')
  await w.press('Mod+Enter')
  await w.waitFile('Tick.md', (t) => t.includes(`- [x] Tick this task @done(${T})`), `expected "- [x] Tick this task @done(${T})"`)
  await sleep(300)
  await w.cursorAfter('Tick this task')
  await w.press('Mod+Enter')
  await w.waitFile('Tick.md', (t) => /- \[ \] Tick this task\s*$/m.test(t) && !t.includes('@done'), 'unticking should leave "- [ ] Tick this task" with no @done')
})

check(S, 'a ticked task sinks below the open items of its list', '12.3', async () => {
  await w.openNote('fxsink0001', 'Sink first', 'Sink first')
  await w.press('Mod+Enter')
  await w.waitFile('Sink.md', (t, p) => {
    const lines = p.page.split('\n')
    return lines[0] === '- [ ] Sink second' && lines[1] === '- [ ] Sink third' && lines[2].startsWith('- [x] Sink first') && lines[3] === ''
  }, 'expected the list to read: Sink second, Sink third, then the ticked Sink first, then the blank line')
})

check(S, 'ticking a repeating task adds the next one and keeps a record without @repeat', '12.3b', async () => {
  await w.openNote('fxrepeat01', 'Water the plants', 'Water the plants')
  await w.press('Mod+Enter')
  const next = addDays(T, 7)
  await w.waitFile('Repeat.md', (t) => t.includes(`- [ ] Water the plants @repeat(weekly) @due(${next})`) && /- \[x\] Water the plants @due\([0-9-]+\) @done\(/.test(t), `expected an open copy due ${next} with @repeat, and the ticked record without @repeat`)
  const p = page('Repeat.md')
  expect(p.indexOf('- [ ] Water the plants') < p.indexOf('- [x] Water the plants'), 'the new open task should come first, in the task\'s place')
  expect((p.match(/a note under it/g) || []).length === 2, 'the line under the task should go with both the copy and the record')
})

check(S, 'Mod+Alt+Enter cancels a task: [-] and @cancelled(today)', '12.3d', async () => {
  await w.openNote('fxcancel01', 'Cancel this task', 'Cancel this task')
  await w.press('Mod+Alt+Enter')
  await w.waitFile('Cancel.md', (t) => t.includes(`- [-] Cancel this task @cancelled(${T})`), `expected "- [-] Cancel this task @cancelled(${T})"`)
})

check(S, 'the priority key steps a task to P1', '12.2, 16.1', async () => {
  await w.openNote('fxprio0001', 'Prioritise this task', 'Prioritise this task')
  await w.press('Alt+Shift+p')
  await w.waitFile('Priority.md', (t) => /- \[ \] Prioritise this task P1\s*$/m.test(t), 'expected "- [ ] Prioritise this task P1"')
})

check(S, '"Task: move to today" writes today as the planned day', '12.2, 16.1', async () => {
  await w.openNote('fxtoday001', 'Do this today', 'Do this today')
  await w.press('Alt+Shift+t')
  await w.waitFile('Today.md', (t) => t.includes(`- [ ] Do this today >${T}`), `expected "- [ ] Do this today >${T}"`)
})

check(S, 'live preview hides markdown syntax off the cursor line', '5.4, 21', async () => {
  await w.openNote('fxpreview1', 'Second paragraph line', 'Second paragraph line.')
  await sleep(300)
  const t = await w.text()
  expect(t.includes('bold words'), 'the bold text is not shown')
  expect(!t.includes('**bold words**'), 'the ** marks show on a line the cursor is not on')
  expect(!t.includes('[[Tick]]'), 'the [[ ]] of a link show on a line the cursor is not on')
  await w.cursorAfter('bold words')
  await sleep(300)
  expect((await w.text()).includes('**bold words**'), 'on the cursor\'s line the ** marks should show, to edit')
})

check(S, 'Tab nests a list item under the one above; Shift+Tab un-nests it', '5.5', async () => {
  await w.openNote('fxlists001', 'Child item', 'Child item')
  await w.press('Tab')
  await w.waitFile('Lists.md', (t) => t.includes('\n  - Child item\n'), 'expected "  - Child item" (two spaces) after Tab')
  await w.press('Shift+Tab')
  await w.waitFile('Lists.md', (t) => t.includes('\n- Child item\n'), 'expected "- Child item" again after Shift+Tab')
})

check(S, 'Alt+Down moves a list item past its neighbour', '5.5', async () => {
  await w.openNote('fxmove0001', 'Alpha row', 'Alpha row')
  await w.press('Alt+ArrowDown')
  await w.waitFile('Move.md', (t, p) => p.page.startsWith('- Beta row\n- Alpha row\n- Gamma row'), 'expected Beta, Alpha, Gamma')
})

check(S, '[[ offers notes, and choosing one writes the link', '5.11, 21', async () => {
  await w.openNote('fxwrite001', 'Start here', 'Start here.')
  await w.typeKeys(' See [[Link targ')
  await sleep(600)
  await w.press('Enter')
  await w.waitFile('Write links.md', (t) => t.includes('See [[Link target]]'), 'expected "See [[Link target]]" in the file')
})

check(S, 'Mod+Z undoes typing', '5.13', async () => {
  await w.openNote('fxundo0001', 'Undo base', 'Undo base.')
  await w.type(' Gone again')
  await w.waitFile('Undo.md', (t) => t.includes('Undo base. Gone again'), 'the typing was not saved')
  await sleep(700)
  await w.press('Mod+z')
  await w.waitFile('Undo.md', (t) => t.includes('Undo base.') && !t.includes('Gone again'), 'Mod+Z did not take the typing back out of the file')
})

check(S, 'the side panel lists backlinks', '6.4, 21', async () => {
  await w.openNote('fxtick0001', 'Tick this task')
  let t = await w.text()
  if (!t.includes('Backlinks')) {
    await w.press('Mod+.')
    await sleep(400)
    t = await w.text()
  }
  expect(t.includes('Backlinks'), 'no side panel with Backlinks (tried Mod+.)')
  expect(t.includes('Preview'), 'the note "Preview", which links to "Tick", is not listed')
})

check(S, 'Mod+E switches to reading and back', '5.1', async () => {
  await w.openNote('fxpreview1', 'Second paragraph line', 'Second paragraph line.')
  await w.press('Mod+e')
  await sleep(500)
  const reading = await w.browser.eval(`!document.querySelector('[contenteditable="true"]') || ![...document.querySelectorAll('[contenteditable="true"]')].some((e) => e.innerText.includes('Second paragraph line'))`)
  expect(reading, 'after Mod+E the note is still editable')
  await w.press('Mod+e')
  await sleep(500)
  const back = await w.browser.eval(`[...document.querySelectorAll('[contenteditable="true"], textarea')].some((e) => (e.innerText || e.value).includes('Second paragraph line'))`)
  equal(back, true, 'editable again after a second Mod+E')
})
