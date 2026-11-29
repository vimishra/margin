// Makes the printable copies of the guides that ship with the installer: `npm run docs:pdf`.
// Headless Chrome (or Chromium) prints each docs/*.html page to a PDF, driven over the DevTools protocol with Node's
// own WebSocket, so nothing else is installed for it. CHROME points at another browser binary. The result is
// build/Documentation/, holding an HTML and a PDF copy of each guide; it is generated, not checked in.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'build', 'Documentation')
// The three guides of the Help menu, under the names they have there, and the specification they link to.
const GUIDES = [
  ['user-guide', 'Margin User Guide'],
  ['operations', 'Margin Theory of Operations'],
  ['triage', 'Margin Triage Guide'],
  ['design', 'Margin Design Guide'],
  ['specification', 'Margin Specification'],
]

function chrome() {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  const found = candidates.find((c) => c && fs.existsSync(c))
  if (!found) {
    console.error('No Chrome or Chromium found for printing the guides. Install one, or set CHROME to its path.')
    process.exit(1)
  }
  return found
}

// Only guides whose page changed since their PDF was printed (or this script did) are printed again; with none, Chrome
// is not started at all. MARGIN_DOCS_FORCE=1 prints them all.
const pdfOf = (name) => path.join(out, `${name}.pdf`)
const mtime = (f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)
const self = fileURLToPath(import.meta.url)
const stale = GUIDES.filter(([page, name]) => {
  if (process.env.MARGIN_DOCS_FORCE) return true
  const printed = mtime(pdfOf(name))
  return !printed || printed < mtime(path.join(root, 'docs', `${page}.html`)) || printed < mtime(self) || !fs.existsSync(path.join(out, `${name}.html`))
})
if (!stale.length) {
  console.log('build/Documentation: every guide is up to date')
  process.exit(0)
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-docs-'))
const browser = spawn(chrome(), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
// The profile folder goes once Chrome has stopped writing to it.
const cleanup = async () => {
  const stopped = new Promise((resolve) => browser.once('exit', resolve))
  browser.kill()
  await stopped
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}

// Chrome says where its DevTools endpoint is on stderr.
const wsUrl = await new Promise((resolve, reject) => {
  let err = ''
  browser.stderr.on('data', (d) => {
    err += d
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(err)
    if (m) resolve(m[1])
  })
  browser.on('exit', () => reject(new Error(`Chrome stopped:\n${err}`)))
  // unref: once Chrome is up, this timer must not keep the script running (it used to, for 20 s every run).
  setTimeout(() => reject(new Error('Chrome did not start')), 20000).unref()
})

const ws = new WebSocket(wsUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
let nextId = 0
const waiting = new Map()
const listeners = new Set()
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && waiting.has(msg.id)) {
    const { resolve, reject } = waiting.get(msg.id)
    waiting.delete(msg.id)
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
  } else if (msg.method) listeners.forEach((f) => f(msg))
})
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    waiting.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, sessionId }))
  })

try {
  fs.mkdirSync(out, { recursive: true })
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  await send('Page.enable', {}, sessionId)
  // Paper is light, whatever the computer is set to.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, sessionId)
  for (const [page, name] of stale) {
    const source = path.join(root, 'docs', `${page}.html`)
    // The copy stands alone in a folder, so the links to the other guides point at their new names.
    let html = fs.readFileSync(source, 'utf8')
    for (const [other, otherName] of GUIDES) html = html.replaceAll(`href="${other}.html`, `href="${encodeURI(otherName)}.html`)
    fs.writeFileSync(path.join(out, `${name}.html`), html)
    const loaded = new Promise((resolve) => {
      const f = (msg) => {
        if (msg.method !== 'Page.loadEventFired' || msg.sessionId !== sessionId) return
        listeners.delete(f)
        resolve()
      }
      listeners.add(f)
    })
    await send('Page.navigate', { url: pathToFileURL(source).href }, sessionId)
    await loaded
    const inch = 0.7
    const { data } = await send(
      'Page.printToPDF',
      {
        paperWidth: 8.27,
        paperHeight: 11.69,
        printBackground: true,
        marginTop: inch,
        marginBottom: inch,
        marginLeft: inch,
        marginRight: inch,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: `<div style="width:100%;font:8px -apple-system,Helvetica,sans-serif;color:#888;padding:0 0.7in;display:flex;justify-content:space-between"><span>${name}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      },
      sessionId,
    )
    const pdf = Buffer.from(data, 'base64')
    fs.writeFileSync(path.join(out, `${name}.pdf`), pdf)
    console.log(`build/Documentation/${name}.pdf  ${(pdf.length / 1024).toFixed(0)} KB`)
  }
} finally {
  ws.close()
  await cleanup()
}
