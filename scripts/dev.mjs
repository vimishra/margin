// `npm run dev`: the page from Vite (reloads on every change under src/) at http://localhost:4321, and the Rust
// server for the API, notes' files and guides one port up, which Vite passes those addresses on to.
// PORT, VAULT_DIR and MARGIN_DATA_DIR work as for the server itself.
import { spawn } from 'node:child_process'

const port = Number(process.env.PORT || 4321)
const api = port + 1
const children = []
const run = (cmd, args, env) => {
  const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } })
  child.on('exit', (code) => {
    children.forEach((c) => c.kill())
    process.exit(code ?? 0)
  })
  children.push(child)
}
run('cargo', ['run', '--quiet', '-p', 'margin-web', '--', '--api'], { PORT: String(api) })
run('npx', ['vite', '--port', String(port), '--strictPort'], { MARGIN_API_PORT: String(api) })
process.on('SIGINT', () => children.forEach((c) => c.kill()))
