// A headless Chrome (or Chromium), driven over the DevTools protocol with Node's own WebSocket: no packages to
// install. Only what a person could do is used: go to an address, press keys, type, click on visible text, read
// what is on the screen. Nothing here knows how the app under test is built.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function findChrome() {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  return candidates.find((c) => c && fs.existsSync(c)) || null
}

const isMac = process.platform === 'darwin'
// Modifier bits as the protocol counts them.
const MOD = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 }

const KEYS = {
  Enter: { code: 'Enter', key: 'Enter', keyCode: 13, text: '\r' },
  Escape: { code: 'Escape', key: 'Escape', keyCode: 27 },
  Tab: { code: 'Tab', key: 'Tab', keyCode: 9 },
  Backspace: { code: 'Backspace', key: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', key: 'Delete', keyCode: 46 },
  ArrowUp: { code: 'ArrowUp', key: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', key: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', key: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', key: 'ArrowRight', keyCode: 39 },
  Home: { code: 'Home', key: 'Home', keyCode: 36 },
  End: { code: 'End', key: 'End', keyCode: 35 },
  Space: { code: 'Space', key: ' ', keyCode: 32, text: ' ' },
  F2: { code: 'F2', key: 'F2', keyCode: 113 },
  '[': { code: 'BracketLeft', key: '[', keyCode: 219 },
  ']': { code: 'BracketRight', key: ']', keyCode: 221 },
  '\\': { code: 'Backslash', key: '\\', keyCode: 220 },
  '.': { code: 'Period', key: '.', keyCode: 190 },
  ',': { code: 'Comma', key: ',', keyCode: 188 },
  "'": { code: 'Quote', key: "'", keyCode: 222 },
  '/': { code: 'Slash', key: '/', keyCode: 191 },
}

function keyInfo(name) {
  if (KEYS[name]) return KEYS[name]
  if (/^[a-z]$/i.test(name)) return { code: `Key${name.toUpperCase()}`, key: name.toLowerCase(), keyCode: name.toUpperCase().charCodeAt(0), text: name.toLowerCase() }
  if (/^[0-9]$/.test(name)) return { code: `Digit${name}`, key: name, keyCode: name.charCodeAt(0), text: name }
  throw new Error(`Unknown key ${name}`)
}

export class Browser {
  static async launch({ width = 1400, height = 900, dark = false } = {}) {
    const exe = findChrome()
    if (!exe) throw new Error('No Chrome or Chromium found; set CHROME to its path')
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-conf-chrome-'))
    const proc = spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-renderer-backgrounding', `--user-data-dir=${profile}`, '--remote-debugging-port=0', `--window-size=${width},${height}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
    const url = await new Promise((resolve, reject) => {
      let err = ''
      proc.stderr.on('data', (d) => {
        err += d
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(err)
        if (m) resolve(m[1])
      })
      proc.on('exit', () => reject(new Error(`Chrome stopped:\n${err}`)))
      setTimeout(() => reject(new Error('Chrome did not start')), 20000)
    })
    const b = new Browser(proc, profile, url)
    await b.open()
    await b.page(width, height, dark)
    return b
  }

  constructor(proc, profile, url) {
    Object.assign(this, { proc, profile, url, nextId: 0, waiting: new Map(), listeners: new Set(), console: [] })
  }

  open() {
    this.ws = new WebSocket(this.url)
    this.ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data)
      if (msg.id && this.waiting.has(msg.id)) {
        const { resolve, reject } = this.waiting.get(msg.id)
        this.waiting.delete(msg.id)
        msg.error ? reject(new Error(`${msg.error.message}`)) : resolve(msg.result)
      } else if (msg.method) this.listeners.forEach((f) => f(msg))
    })
    return new Promise((resolve) => this.ws.addEventListener('open', resolve, { once: true }))
  }

  send(method, params = {}, session = this.session) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      this.waiting.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params, sessionId: session }))
    })
  }

  async page(width, height, dark) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' }, undefined)
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true }, undefined)
    this.session = sessionId
    await this.send('Page.enable')
    await this.send('Runtime.enable')
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
    await this.colorScheme(dark ? 'dark' : 'light')
    // The page should behave as if it had the keyboard and were in front.
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    // Answer any confirm() with OK, as a person going ahead would, and keep what the page logs.
    this.listeners.add((msg) => {
      if (msg.sessionId !== this.session) return
      if (msg.method === 'Page.javascriptDialogOpening') void this.send('Page.handleJavaScriptDialog', { accept: true })
      if (msg.method === 'Runtime.exceptionThrown') this.console.push(`error: ${msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text}`)
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') this.console.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`)
    })
  }

  colorScheme(value) {
    return this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })
  }

  async goto(url) {
    const loaded = new Promise((resolve) => {
      const f = (msg) => {
        if (msg.method === 'Page.loadEventFired' && msg.sessionId === this.session) {
          this.listeners.delete(f)
          resolve()
        }
      }
      this.listeners.add(f)
      setTimeout(resolve, 15000)
    })
    await this.send('Page.navigate', { url })
    await loaded
  }

  /** Run an expression in the page and return its value (awaited). */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }

  /** The text a person sees in the page. */
  text() {
    return this.eval('document.body ? document.body.innerText : ""')
  }

  /** Change the address after the # (the page's routes, section 4.3), as typing it in the address bar would. */
  async route(hash) {
    await this.eval(`location.hash = ${JSON.stringify(hash)}; true`)
  }

  /**
   * Press a key with modifiers, written "Mod+Shift+K". Mod is ⌘ on a Mac and Ctrl elsewhere, as in the
   * specification's section 16.
   */
  async press(combo) {
    const parts = combo.split('+')
    const name = parts.pop() || '+'
    let modifiers = 0
    for (const p of parts) modifiers |= p === 'Mod' ? (isMac ? MOD.Meta : MOD.Ctrl) : MOD[p === 'Cmd' ? 'Meta' : p]
    const k = keyInfo(name)
    const shifted = modifiers & MOD.Shift && k.text && /[a-z]/.test(k.text) ? k.text.toUpperCase() : k.text
    // Text is only produced by a key with no modifier other than Shift.
    const text = modifiers & ~MOD.Shift ? undefined : shifted
    const base = { modifiers, code: k.code, key: shifted && !text ? k.key : (shifted ?? k.key), windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode }
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    await new Promise((r) => setTimeout(r, 30))
  }

  /** Type text into whatever has the keyboard, as typing would (Enter for a line break). */
  async type(text) {
    for (const part of text.split(/(\n)/)) {
      if (part === '\n') await this.press('Enter')
      else if (part) await this.send('Input.insertText', { text: part })
    }
    await new Promise((r) => setTimeout(r, 30))
  }

  /** Type text one key at a time, as a person does (slower than `type`, but what completion lists react to). */
  async typeKeys(text) {
    for (const ch of text) {
      if (ch === '\n') {
        await this.press('Enter')
        continue
      }
      let info = null
      try {
        info = keyInfo(ch === ' ' ? 'Space' : ch)
      } catch {}
      const base = { key: ch, code: info?.code || '', windowsVirtualKeyCode: info?.keyCode || ch.toUpperCase().charCodeAt(0), modifiers: /[A-Z]/.test(ch) ? MOD.Shift : 0 }
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: ch, unmodifiedText: ch })
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  async click(x, y, opts = {}) {
    const base = { x, y, button: opts.button || 'left', clickCount: opts.count || 1, modifiers: opts.modifiers || 0 }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base })
    await new Promise((r) => setTimeout(r, 50))
  }

  /**
   * Click at the end (or start) of the first visible piece of text containing `needle`, inside `within` (a CSS
   * selector, default the whole page). Returns false when it is not on the screen.
   */
  async clickText(needle, { within = 'body', at = 'end', editable = false } = {}) {
    const pos = await this.eval(`(() => {
      const roots = [...document.querySelectorAll(${JSON.stringify(within)})]
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.data.indexOf(${JSON.stringify(needle)})
          if (i < 0) continue
          if (${editable} && !n.parentElement.closest('[contenteditable="true"], textarea')) continue
          const r = document.createRange()
          const off = ${at === 'start' ? 'i' : `i + ${needle.length}`}
          r.setStart(n, off); r.setEnd(n, off)
          let rect = r.getBoundingClientRect()
          if (!rect.height) { r.setStart(n, i); r.setEnd(n, i + ${needle.length}); rect = r.getBoundingClientRect(); if (!rect.height) continue; return { x: ${at === 'start' ? 'rect.left + 1' : 'rect.right - 1'}, y: rect.top + rect.height / 2 } }
          if (rect.bottom < 0 || rect.top > innerHeight) { n.parentElement.scrollIntoView({ block: 'center' }); const r2 = r.getBoundingClientRect(); return { x: r2.left, y: r2.top + r2.height / 2 } }
          return { x: rect.left, y: rect.top + rect.height / 2 }
        }
      }
      return null
    })()`)
    if (!pos) return false
    await this.click(pos.x, pos.y)
    return true
  }

  /**
   * Click the smallest visible element whose text matches `pattern` (a RegExp source, case-insensitive); with
   * `controls`, only buttons, links, tabs and options.
   */
  async clickMatching(pattern, { controls = false, first = false } = {}) {
    const pos = await this.eval(`(() => {
      const re = new RegExp(${JSON.stringify(pattern)}, 'i')
      let best = null
      for (const el of document.querySelectorAll(${JSON.stringify(controls ? 'button, a, [role="button"], [role="tab"], [role="link"], [role="option"], [role="menuitem"]' : 'body *')})) {
        const t = (el.innerText || '').trim()
        if (!t || !re.test(t)) continue
        const r = el.getBoundingClientRect()
        if (!r.width || !r.height) continue
        if (!best || r.width * r.height < best.area) best = { area: r.width * r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }
        if (${first}) break
      }
      return best
    })()`)
    if (!pos) return false
    await this.click(pos.x, pos.y)
    return true
  }

  /** Click the first button or link whose visible label or accessible name contains `label`. */
  async clickButton(label) {
    const pos = await this.eval(`(() => {
      const want = ${JSON.stringify(label.toLowerCase())}
      const els = [...document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="option"], [role="tab"]')]
      const el = els.find((e) => { const r = e.getBoundingClientRect(); return r.width && r.height && ((e.innerText || '').toLowerCase().includes(want) || (e.getAttribute('aria-label') || '').toLowerCase().includes(want) || (e.title || '').toLowerCase().includes(want)) })
      if (!el) return null
      el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })()`)
    if (!pos) return false
    await this.click(pos.x, pos.y)
    return true
  }

  /** Is the keyboard in a place where typing goes into text (an editor or a field)? */
  editing() {
    return this.eval(`(() => { const a = document.activeElement; return !!a && (a.isContentEditable || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox','radio','button'].includes(a.type))) })()`)
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
  }

  async close() {
    try {
      this.ws.close()
    } catch {}
    const stopped = new Promise((r) => this.proc.once('exit', r))
    this.proc.kill()
    await Promise.race([stopped, new Promise((r) => setTimeout(r, 3000))])
    fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 5 })
  }
}
