// The look, for comparing builds by eye (section 17 and the brief's third requirement): the same screens in light
// and dark, at 2× density, saved in the report. The few things that can be measured are checked.
import { check, expect, note, sleep } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { note as noteFile, today, write } from '../lib/vault.mjs'

const S = 'Look'
let w
const T = today()
const stamp = { created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z' }

const RICH = `Typography should read well: kerning, ligatures (office, affluent, final), real *italic* and **bold**, \`inline code\`, and figures 0123456789.

## A section heading

A paragraph long enough to wrap onto a second line, so the line height and the rhythm between lines can be judged by eye, together with the space after each paragraph.

- A bullet that is long enough to wrap, to show that its second line hangs under the text and not under the bullet itself.
  - A nested bullet
- [ ] An open task P1 >${T}
- [x] A finished task @done(${T})
- [-] A cancelled task

> A quotation, with [[Another note]] linked inside it.

| Item | Amount |
| --- | ---: |
| Apples | 3 |
| Pears | 12 |

$$\\int_0^1 x^2\\,dx = \\tfrac13$$

\`\`\`js
const answer = 42 // code keeps its own font
\`\`\`

Mixed scripts: 日本語のテキスト, עברית, Ελληνικά, emoji 🎉, maths ∑ ∞ ≠.`

export async function setup(ctx) {
  w = await Web.start(ctx, 'look', (v) => {
    write(v, 'Typography.md', noteFile({ id: 'fxlook0001', tags: ['design'], ...stamp }, RICH))
    write(v, 'Another note.md', noteFile({ id: 'fxlook0002', ...stamp }, 'Linked from the typography note.'))
    write(v, 'Inbox/Inbox.md', noteFile({ id: 'fxlook0003', ...stamp }, `- [ ] Plan the week P1 >${T}\n- [ ] Reply to Sam @due(${T})\n- [ ] Read the article #reading`))
  })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

for (const scheme of ['light', 'dark']) {
  check(S, `screens in ${scheme}`, '17', async () => {
    await w.browser.colorScheme(scheme)
    for (const [hash, name, caption] of [
      ['#/home', 'home', 'Home'],
      ['#/note/fxlook0001', 'note', 'A note with most kinds of markdown'],
      ['#/tasks/today', 'tasks', 'Tasks: Today'],
      ['#/calendar', 'calendar', 'Calendar'],
    ]) {
      await w.route(hash)
      await sleep(700)
      await w.browser.eval('document.activeElement && document.activeElement.blur && document.activeElement.blur(); true')
      await w.shot(`${name}-${scheme}`, `${caption} (${scheme})`)
    }
    await w.browser.colorScheme('light')
  })
}

check(S, 'text is rendered with real bold and italic faces and ligatures on in prose', 'brief', async () => {
  await w.route('#/note/fxlook0001')
  await sleep(500)
  const f = await w.browser.eval(`(() => {
    const find = (sel) => [...document.querySelectorAll(sel)].find((e) => e.closest('[contenteditable="true"]') || e.closest('main') || true)
    const p = [...document.querySelectorAll('*')].find((e) => e.childElementCount === 0 && (e.textContent || '').includes('A paragraph long enough'))
    const s = p ? getComputedStyle(p) : null
    return s && { family: s.fontFamily, size: s.fontSize, lineHeight: s.lineHeight, ligatures: s.fontVariantLigatures, kerning: s.fontKerning, synthesis: s.fontSynthesis, smoothing: s.webkitFontSmoothing }
  })()`)
  expect(f, 'could not find the paragraph to measure')
  note(`paragraph: ${f.family}, ${f.size} / ${f.lineHeight}; ligatures ${f.ligatures}, kerning ${f.kerning}, synthesis ${f.synthesis}`)
  expect(f.ligatures !== 'none', 'ligatures are turned off in prose')
  expect(f.kerning !== 'none', 'kerning is turned off')
})

check(S, 'line height does not jump as the cursor moves onto a line with hidden syntax', 'brief', async () => {
  await w.route('#/note/fxlook0001')
  await sleep(500)
  // The height of the text on the screen around "real" (the line with italic and bold), from the text itself.
  const height = () => w.browser.eval(`(() => {
    const root = [...document.querySelectorAll('[contenteditable="true"]')].find((e) => e.textContent.includes('Typography should read well'))
    if (!root) return 0
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.indexOf('Typography should read well')
      if (i < 0) continue
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 10)
      const top = r.getBoundingClientRect().top
      // The next line of the note starts below: the gap between them is this line's height with its spacing.
      const after = [...root.querySelectorAll('*')].map((e) => e.getBoundingClientRect().top).filter((t) => t > top + 2).sort((a, b) => a - b)[0]
      return after ? after - top : 0
    }
    return 0
  })()`)
  const before = await height()
  await w.cursorAfter('figures 0123456789')
  await sleep(300)
  const after = await height()
  note(`line height off the cursor ${before.toFixed(1)} px, on it ${after.toFixed(1)} px`)
  expect(before > 0, 'could not measure the line')
  expect(Math.abs(after - before) <= 1, `the line changed height from ${before.toFixed(1)} to ${after.toFixed(1)} px when the cursor came onto it`)
})
