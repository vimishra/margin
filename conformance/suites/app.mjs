// The app as a whole: first run, the server's fixed addresses (section 2.1), search (7), settings (15), every view
// (4.3), light and dark (17, 21), and no traffic to anywhere else (21).
import { App } from '../lib/app.mjs'
import { check, equal, expect, note, sleep, until } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { files, note as noteFile, write } from '../lib/vault.mjs'
import fs from 'node:fs'
import path from 'node:path'

const S = 'App'
let w
let starter = []
const stamp = { created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z' }

export async function setup(ctx) {
  // First run on an empty folder, to see the starter notes (section 3.1).
  const empty = path.join(ctx.scratch, 'app-empty', 'Notes')
  fs.mkdirSync(empty, { recursive: true })
  const first = new App({ command: ctx.web, cwd: ctx.cwd, port: ctx.port, scratch: path.join(ctx.scratch, 'app-empty') })
  await first.start(empty)
  await sleep(500)
  starter = files(empty).filter((f) => f.endsWith('.md'))
  await first.stop()

  w = await Web.start(ctx, 'app', (v) => {
    write(v, 'Searchable.md', noteFile({ id: 'fxsearch01', ...stamp }, 'The word zanzibarquokka appears only here.'))
    write(v, 'attachments/pixel.png', Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('latin1'))
    write(v, 'Rich.md', noteFile({ id: 'fxrich0001', tags: ['demo'], ...stamp }, '# Heading one\n\nSome *italic* and **bold** text, `code`, and a [[Searchable]] link.\n\n- [ ] A task P1\n- [x] A done task\n\n| Name | Count |\n| --- | --- |\n| Apples | 3 |\n\n$$E = mc^2$$\n\n> A quote.'))
  })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

check(S, 'an empty notes folder gets about 15 starter notes on first run', '3.1', async () => {
  expect(starter.length >= 10 && starter.length <= 25, `${starter.length} notes were made: ${starter.slice(0, 20).join(', ')}`)
})

check(S, 'the server answers its fixed addresses', '2.1', async () => {
  const get = (p) => fetch(w.url + p)
  const state = await get('/api/state')
  equal(state.status, 200, 'GET /api/state')
  expect((state.headers.get('content-type') || '').includes('json'), '/api/state is not JSON')
  const body = await state.json()
  expect(JSON.stringify(body).includes('zanzibarquokka'), '/api/state does not carry every note')
  equal((await get('/files/attachments/pixel.png')).status, 200, 'an attachment from /files/')
  const hidden = await get('/files/.margin/config.json')
  expect(hidden.status >= 400, `a hidden file was served (${hidden.status})`)
  const guide = await get('/docs/user-guide.html')
  equal(guide.status, 200, 'GET /docs/user-guide.html')
  expect((guide.headers.get('content-type') || '').includes('html'), 'the guide is not HTML')
})

check(S, '⌘K search finds a note by a word in its text', '7', async () => {
  await w.route('#/home')
  await sleep(300)
  await w.press('Mod+k')
  await sleep(300)
  await w.type('zanzibarquokka')
  await w.waitText('Searchable', 'the note was not found')
  await w.press('Enter')
  await until(async () => (await w.browser.eval('location.hash')).includes('fxsearch01'), 'Enter did not open the note', 3000)
})

check(S, 'Settings search finds a setting', '15, 21', async () => {
  await w.press('Mod+,')
  await sleep(500)
  expect(await w.browser.editing(), 'Settings did not open with its search box focused')
  await w.type('attachments folder')
  await sleep(400)
  expect(/attachments/i.test(await w.text()), 'searching settings for "attachments folder" found nothing')
  await w.press('Escape')
  await sleep(200)
})

for (const [route, shows] of [
  ['#/home', ''],
  ['#/all', 'Searchable'],
  ['#/journal', ''],
  ['#/calendar', ''],
  ['#/tasks', ''],
  ['#/research', ''],
  ['#/scratch', ''],
  ['#/tag/demo', 'Rich'],
  ['#/trash', ''],
  ['#/review', ''],
]) {
  check(S, `the view ${route} opens without errors`, '4.3', async () => {
    w.browser.console.length = 0
    await w.route(route)
    await sleep(500)
    const t = await w.text()
    expect(t.trim().length > 20, 'the view is empty')
    if (shows) expect(t.includes(shows), `"${shows}" is not shown`)
    const errors = w.browser.console.filter((c) => c.startsWith('error'))
    expect(!errors.length, `errors in the page: ${errors.slice(0, 3).join(' | ')}`)
  })
}

/** The colour behind the middle of the main area, from the nearest element with one. */
const background = () =>
  w.browser.eval(`(() => {
    let el = document.elementFromPoint(innerWidth * 0.6, innerHeight * 0.5)
    while (el) { const c = getComputedStyle(el).backgroundColor; if (c && !/rgba\\(.*,\\s*0\\)$/.test(c) && c !== 'transparent') return c; el = el.parentElement }
    return getComputedStyle(document.documentElement).backgroundColor
  })()`)
const luminance = (rgb) => {
  const [r, g, b] = (rgb.match(/[\d.]+/g) || []).map(Number)
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

check(S, 'light and dark both work, following the system', '17, 21', async () => {
  await w.route('#/note/fxrich0001')
  await w.browser.colorScheme('light')
  await sleep(500)
  const light = luminance(await background())
  await w.browser.colorScheme('dark')
  await sleep(500)
  const dark = luminance(await background())
  await w.browser.colorScheme('light')
  note(`page brightness: light ${light.toFixed(2)}, dark ${dark.toFixed(2)}`)
  expect(light > 0.8, `the light theme's page is not light (${light.toFixed(2)})`)
  expect(dark < 0.25, `the dark theme's page is not dark (${dark.toFixed(2)})`)
})

check(S, 'the page talks to nothing but its own server', '21', async () => {
  const own = new URL(w.url).host
  const others = [...w.hosts].filter((h) => h !== own && h !== `localhost:${new URL(w.url).port}`)
  expect(!others.length, `requests went to: ${others.join(', ')}`)
})
