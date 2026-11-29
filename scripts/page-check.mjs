// Checks small display rules of the page (src/lib/taskRows.ts, and how daily notes are named in src/lib/util.ts) that
// have no other test. Run with `npm run test:page`;
// part of `npm test`.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' })
const { withoutPillHyphen, isToolFolder, dayCount } = await vite.ssrLoadModule('/src/lib/taskRows.ts')
const { dailyTitle, dailyTabTitle, displayTitle, tabTitle, searchTitle, ordinal } = await vite.ssrLoadModule('/src/lib/util.ts')
let checks = 0
const check = (name, fn) => {
  fn()
  checks++
  if (process.argv.includes('-v')) console.log('ok', name)
}
// Task text as renderInline draws it (it needs a browser for DOMPurify, so the HTML is written out here, in its shape).
const web = (t, url = 'https://example.com/c') => `<a href="${url}" target="_blank" rel="noopener noreferrer">${t}</a>`
const note = (t) => `<a class="wikilink" data-target="${t}" href="#">${t}</a>`
const tag = (t) => `<a class="hashtag" style="--tag-hue: 285" data-tag="${t}" href="#/tag/${t}">#${t}</a>`
const row = (html) => withoutPillHyphen(html)

check('a hyphen or dash before a web link (a pill) is not drawn', () => {
  for (const dash of ['-', '–', '—']) assert.doesNotMatch(row(`Backfills ${dash} ${web('chat')}`), /[-–—]\s*<a/)
  assert.match(row(`Backfills - ${web('chat')}`), /^Backfills <a /)
})
check('two pills: both hyphens go', () => {
  assert.equal((row(`Fix it - ${web('chat')} - ${web('email')}`).match(/ [-–—] /g) || []).length, 0)
})
check('a hyphen before a note link, a tag or anything else stays', () => {
  assert.match(row(`Plan - ${note('Project X')}`), / - <a[^>]*wikilink/)
  assert.match(row(`Plan - ${tag('focus')}`), / - <a[^>]*hashtag/)
  assert.match(row('well-known - plain words'), /well-known - plain words/)
})
check('a hyphen with no space around it stays', () => {
  assert.match(row(`x-${web('chat')}`), /x-<a/)
})
check('tool folders: a leading underscore in any part of the path', () => {
  assert.equal(isToolFolder('_agents'), true)
  assert.equal(isToolFolder('_agents/runs'), true)
  assert.equal(isToolFolder('Work/_scratch'), true)
  assert.equal(isToolFolder('Work'), false)
  assert.equal(isToolFolder('Work/my_notes'), false)
})
check('a daily note is named "Wed, Nov 4th, 2026", and "Wed, Nov 4" on its tab', () => {
  assert.equal(dailyTitle('2026-11-04', true), 'Wed, Nov 4th, 2026')
  assert.equal(dailyTabTitle('2026-11-04', true), 'Wed, Nov 4')
  assert.equal(dailyTitle('2026-11-28', true), 'Sat, Nov 28th, 2026')
  assert.equal(dailyTitle('2027-01-01', true), 'Fri, Jan 1st, 2027')
})
check('ordinals: 1st 2nd 3rd 4th, 11th to 13th, 21st 22nd 23rd, 30th 31st', () => {
  assert.deepEqual([1, 2, 3, 4, 10, 11, 12, 13, 14, 20, 21, 22, 23, 24, 30, 31].map(ordinal), ['1st', '2nd', '3rd', '4th', '10th', '11th', '12th', '13th', '14th', '20th', '21st', '22nd', '23rd', '24th', '30th', '31st'])
})
check('only daily notes are renamed, and only for show; the full date still finds them', () => {
  const day = { type: 'daily', title: '2026-11-04' }
  assert.equal(day.title, '2026-11-04')
  assert.match(searchTitle(day), /Wednesday/)
  assert.match(searchTitle(day), /November/)
  assert.match(searchTitle(day), /Nov 4th/)
  // An ordinary note called like a day, and a daily note not called like one, keep their titles.
  for (const n of [{ type: 'note', title: '2026-11-04' }, { type: 'daily', title: 'Standup' }, { type: 'note', title: 'Navarro' }]) {
    assert.equal(displayTitle(n), n.title)
    assert.equal(tabTitle(n), n.title)
    assert.equal(searchTitle(n), n.title)
  }
})
check('the counts of Tasks for this day name what they count and leave out a zero', () => {
  const n = (focus, left, late = 0, carried = 0) => dayCount({ focus, left, late, carried })
  assert.equal(n(2, 0), '2 focus')
  assert.equal(n(2, 3), '2 focus · 3 for today')
  assert.equal(n(0, 3), '3 open')
  assert.equal(n(0, 3, 1, 2), '3 open · 1 overdue · 2 from earlier days')
  assert.equal(n(0, 0, 2), '2 overdue')
  assert.equal(n(1, 0, 0, 4), '1 focus · 4 from earlier days')
  assert.equal(n(0, 0), '0 open')
})

await vite.close()
console.log(`page rules: ${checks} checks passed`)
