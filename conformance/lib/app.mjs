// Starting the browser version of the build under test on a scratch notes folder, and stopping it.
//
// The build is started with the command given to the runner (--web), with VAULT_DIR set to the scratch folder (the
// specification's section 3.1) and PORT to the port (4321 by default, section 2). HOME, and the per-user data folders
// that follow from it, point into the scratch folder too, so the build's own data (history, trash, settings) can
// never land beside the user's real ones; the toolchain folders (cargo, rustup, npm, nvm) keep their real places so
// a command such as `npm run serve` still works.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const realHome = os.homedir()

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer()
    s.once('error', () => resolve(false))
    s.once('listening', () => s.close(() => resolve(true)))
    s.listen(port, '127.0.0.1')
  })
}

export class App {
  constructor({ command, cwd, port, scratch }) {
    Object.assign(this, { command, cwd, port, scratch })
    this.url = `http://127.0.0.1:${port}`
  }

  /** Start on `vault`; resolves once the page answers. */
  async start(vault) {
    if (!(await portFree(this.port))) throw new Error(`Port ${this.port} is in use. Stop whatever is on it (another Margin?) or pass --port.`)
    const home = path.join(this.scratch, 'home')
    fs.mkdirSync(path.join(home, 'Documents'), { recursive: true })
    const env = {
      ...process.env,
      VAULT_DIR: vault,
      PORT: String(this.port),
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      APPDATA: path.join(home, 'AppData'),
      MARGIN_DATA_DIR: path.join(this.scratch, 'data'),
      // Nothing under test may reach Todoist.
      MARGIN_TODOIST_API: 'http://127.0.0.1:9/no-todoist-in-tests',
      CARGO_HOME: process.env.CARGO_HOME || path.join(realHome, '.cargo'),
      RUSTUP_HOME: process.env.RUSTUP_HOME || path.join(realHome, '.rustup'),
      npm_config_cache: process.env.npm_config_cache || path.join(realHome, '.npm'),
      NVM_DIR: process.env.NVM_DIR || path.join(realHome, '.nvm'),
    }
    this.log = ''
    this.proc = spawn(this.command, { shell: true, cwd: this.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    this.proc.stdout.on('data', (d) => (this.log = (this.log + d).slice(-20000)))
    this.proc.stderr.on('data', (d) => (this.log = (this.log + d).slice(-20000)))
    const exited = new Promise((resolve) => this.proc.once('exit', (code) => resolve(code)))
    const end = Date.now() + 90_000
    for (;;) {
      const done = await Promise.race([exited.then((c) => ({ exited: c })), new Promise((r) => setTimeout(() => r(null), 150))])
      if (done) throw new Error(`The build stopped (code ${done.exited}) before answering:\n${this.log.slice(-2000)}`)
      try {
        const r = await fetch(this.url + '/', { signal: AbortSignal.timeout(1000) })
        if (r.ok) return
      } catch {}
      if (Date.now() > end) throw new Error(`Nothing answered at ${this.url} within 90 s:\n${this.log.slice(-2000)}`)
    }
  }

  async stop() {
    if (!this.proc || this.proc.exitCode !== null) return
    const exited = new Promise((resolve) => this.proc.once('exit', resolve))
    try {
      // The whole process group: a shell, npm or cargo may sit between us and the server.
      process.kill(-this.proc.pid, 'SIGTERM')
    } catch {
      this.proc.kill('SIGTERM')
    }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))])
    if (this.proc.exitCode === null) {
      try {
        process.kill(-this.proc.pid, 'SIGKILL')
      } catch {}
    }
    for (let i = 0; i < 40 && !(await portFree(this.port)); i++) await new Promise((r) => setTimeout(r, 100))
  }
}
