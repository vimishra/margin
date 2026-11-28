// What the browser-version suites share: start the build on a fresh scratch folder, open a browser on it, and the
// few ways a person reaches things: an address (section 4.3), a key (section 16), visible text.
import fs from 'node:fs'
import path from 'node:path'
import { App } from './app.mjs'
import { Browser } from './browser.mjs'
import { Failure, expect, sleep, until } from './harness.mjs'
import { parse, read } from './vault.mjs'

export class Web {
  /** Start the build on a new scratch folder filled by `fill(vault)`. */
  static async start(ctx, label, fill, opts = {}) {
    const vault = path.join(ctx.scratch, label, 'Notes')
    fs.rmSync(path.dirname(vault), { recursive: true, force: true })
    fs.mkdirSync(vault, { recursive: true })
    fill?.(vault)
    const app = new App({ command: ctx.web, cwd: ctx.cwd, port: ctx.port, scratch: path.join(ctx.scratch, label) })
    await app.start(vault)
    const browser = await Browser.launch({ dark: opts.dark })
    const w = new Web(ctx, app, browser, vault)
    await w.home()
    return w
  }

  constructor(ctx, app, browser, vault) {
    Object.assign(this, { ctx, app, browser, vault, hosts: new Set() })
    // Every address the page asks for, to check it talks to nothing but its own server (section 21).
    void browser.send('Network.enable')
    browser.listeners.add((msg) => {
      if (msg.method === 'Network.requestWillBeSent') {
        try {
          const u = new URL(msg.params.request.url)
          if (/^https?:$/.test(u.protocol)) this.hosts.add(u.host)
        } catch {}
      }
    })
  }

  get url() {
    return this.app.url
  }

  async stop() {
    await this.browser.close()
    await this.app.stop()
  }

  /** Load the app and wait until it shows something. */
  async home() {
    await this.browser.goto(this.url + '/')
    await until(async () => (await this.browser.text()).trim().length > 20, 'the app did not show anything after loading', 20000)
  }

  async route(hash) {
    await this.browser.route(hash)
    await sleep(250)
  }

  text() {
    return this.browser.text()
  }

  async waitText(needle, message, timeout = 5000) {
    return until(async () => (await this.text()).includes(needle), message || `"${needle}" did not appear on the screen`, timeout)
  }

  /** Open a note by its id (`#/note/<id>`), wait for `shows` on the screen, and put the cursor at the end of `at`. */
  async openNote(id, shows, at) {
    await this.route(`#/note/${id}`)
    await this.waitText(shows, `the note ${id} did not open (no "${shows}" on the screen)`)
    if (at) await this.cursorAfter(at)
  }

  /** Put the editor's cursor right after `needle` (clicking there). */
  async cursorAfter(needle, where = 'end') {
    const ok = await until(() => this.browser.clickText(needle, { editable: true, at: where }), `"${needle}" is not in an editable part of the note`, 4000)
    expect(ok, `could not click on "${needle}"`)
    await until(() => this.browser.editing(), 'clicking the note did not give it the keyboard', 2000)
    await sleep(120)
  }

  press(combo) {
    return this.browser.press(combo)
  }
  type(text) {
    return this.browser.type(text)
  }
  typeKeys(text) {
    return this.browser.typeKeys(text)
  }

  /** Wait until a note file satisfies `test` (it is given the text), as saving takes a moment (section 2.2). */
  async waitFile(rel, test, message, timeout = 5000) {
    let last = ''
    try {
      return await until(() => {
        try {
          last = read(this.vault, rel)
        } catch {
          last = '(no such file)'
          return false
        }
        return test(last, parse(last))
      }, message, timeout)
    } catch (e) {
      throw new Failure(`${e.message}\n--- ${rel} is now:\n${last.slice(0, 1200)}`)
    }
  }

  async shot(name, caption) {
    const dir = path.join(this.ctx.out, 'shots')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${name}.png`)
    await this.browser.screenshot(file)
    this.ctx.shots.push({ file: `shots/${name}.png`, caption })
    return `shots/${name}.png`
  }
}

/** The usual hooks for a browser suite: a screenshot of the screen when a check fails. */
export function failShot(getWeb) {
  return async (ctx, c) => {
    const w = getWeb()
    if (!w) return
    try {
      const name = `fail-${c.suite}-${c.name}`.replace(/[^\w-]+/g, '-').slice(0, 90)
      const dir = path.join(ctx.out, 'shots')
      fs.mkdirSync(dir, { recursive: true })
      await w.browser.screenshot(path.join(dir, `${name}.png`))
      c.shot = `shots/${name}.png`
    } catch {}
  }
}
