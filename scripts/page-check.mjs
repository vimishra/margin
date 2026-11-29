// Checks small display rules of the page (src/lib/taskRows.ts) that have no other test. Run with `npm run test:page`;
// part of `npm test`.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' })
const { withoutPillHyphen, isToolFolder } = await vite.ssrLoadModule('/src/lib/taskRows.ts')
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

await vite.close()
console.log(`page rules: ${checks} checks passed`)
