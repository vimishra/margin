// Runs the same requests against two servers, the Node server of Margin 1.x and the Rust one, on two copies of the same
// scratch notes folder, and compares the answers and the files left behind. Ids, versions and times that are made
// fresh on each side are replaced by placeholders first. The Node server is taken from a checkout of the 1.x line:
// MARGIN_NODE_SERVER, or ../note-taking-tool/server/index.mjs beside this one; without it the test is skipped.
//   node tests/server/parity.mjs            (needs `npx vite build` and `cargo build -p margin-web`)
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..')
const nodeServer = process.env.MARGIN_NODE_SERVER || path.join(root, '..', 'note-taking-tool', 'server', 'index.mjs')
if (!fs.existsSync(nodeServer)) {
  console.log(`Skipped: no Node server to compare with at ${nodeServer} (set MARGIN_NODE_SERVER).`)
  process.exit(0)
}
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-parity-'))

function fixture(dir) {
  const w = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  w('Inbox/Inbox.md', '---\nid: inbox00001\ncreated: \'2026-10-01T10:00:00.000Z\'\nupdated: \'2026-10-02T10:00:00.000Z\'\n---\n- [ ] Call Sam P1 >2026-11-25\n- [x] Done thing @done(2026-11-20)\n')
  w('Projects/Alpha.md', '---\nid: 0123456789\ntitle: \'Alpha: the plan\'\ntags: [work, "#alpha"]\npinned: true\ncreated: 2026-09-01\nupdated: 2026-09-02T08:30\nrating: 4\nscore: 1.0\nowner: Ann\nlinks:\n  - a\n  - b\n---\nSee [[Old]] and [[old|alias]] and [[Old#Part]].\n')
  w('Old.md', '---\nid: 12e45abcde\ncreated: \'2026-10-29T16:33:39.966Z\'\nupdated: \'2026-11-23T07:23:38.930Z\'\n---\n## Part\nText\n')
  w('No front matter.md', 'Just text\n\nmore\n')
  w('Bad yaml.md', '---\n: [ broken\n---\nbody\n')
  w('Daily/2026-11-27.md', '---\nid: day0000001\ntype: daily\ncreated: \'2026-11-27T06:00:00.000Z\'\nupdated: \'2026-11-27T07:00:00.000Z\'\n---\n## Top 3\n- [ ] One\n')
  w('Scratch/Old scratch.md', '---\nid: scr0000001\ntype: scratch\nexpires: \'2020-01-01T00:00:00.000Z\'\ncreated: \'2019-12-01T00:00:00.000Z\'\nupdated: \'2019-12-01T00:00:00.000Z\'\n---\ngone\n')
  w('Assets/keep.png', 'not a png')
  w('attachments/old.png', 'png bytes')
  w('.margin/config.json', JSON.stringify({ attachments: 'Assets', folderTags: { Projects: ['project'] }, triage: { note: 'Triage.md' } }, null, 2))
  w('.hidden/secret.md', 'x')
}

const obsidian = path.join(scratch, 'obsidian')
fs.mkdirSync(path.join(obsidian, 'folder'), { recursive: true })
fs.mkdirSync(path.join(obsidian, 'assets'), { recursive: true })
fs.writeFileSync(path.join(obsidian, 'assets', 'pic one.png'), 'PNG')
fs.writeFileSync(path.join(obsidian, 'folder', 'Note.md'), '---\ntags: [a]\n---\n![[pic one.png|300]] ![[Other note]] [[folder/Deep|alias]] ![](../assets/pic%20one.png) [x](Other.md) [w](https://x.org)\n```\n![[pic one.png]]\n```\n![[missing.png]]\n')
fs.writeFileSync(path.join(obsidian, '2026-01-02.md'), 'a day')
fs.writeFileSync(path.join(obsidian, 'Board.canvas'), JSON.stringify({ nodes: [{ id: 'n1', type: 'text', text: 'Hi [[a/B]]', x: 1.4, y: 2, width: 100, height: 20, color: '4' }, { id: 'n2', type: 'link', url: 'https://e.com' }, { id: 'g', type: 'group', label: 'G' }], edges: [{ fromNode: 'n1', toNode: 'n2' }] }))

function startServer(kind, port, vault, data) {
  const env = { ...process.env, PORT: String(port), VAULT_DIR: vault, MARGIN_DATA_DIR: data, MARGIN_BEAR_THEMES: '', MARGIN_TODOIST_API: 'http://127.0.0.1:9/none' }
  const child = kind === 'node' ? spawn('node', [nodeServer], { env, cwd: path.dirname(path.dirname(nodeServer)) }) : spawn(path.join(root, 'target/debug/margin-web'), [], { env, cwd: root })
  let log = ''
  child.stdout.on('data', (d) => (log += d))
  child.stderr.on('data', (d) => (log += d))
  return new Promise((resolve, reject) => {
    const t = setInterval(async () => {
      try {
        await fetch(`http://127.0.0.1:${port}/api/trash`)
        clearInterval(t)
        resolve({ child, log: () => log })
      } catch {}
    }, 100)
    setTimeout(() => reject(new Error(`${kind} did not start:\n${log}`)), 20000)
  })
}

const sides = {}
const stopAll = () => Object.values(sides).forEach((s) => s.server?.child.kill())
process.on('exit', stopAll)
process.on('uncaughtException', (e) => { console.error(e); stopAll(); process.exit(2) })
for (const [kind, port] of [['node', 4581], ['rust', 4582]]) {
  const vault = path.join(scratch, kind, 'Notes')
  const data = path.join(scratch, kind, 'data')
  fixture(vault)
  sides[kind] = { port, vault, data, server: await startServer(kind, port, vault, data) }
}

async function call(side, method, url, body, raw) {
  const opts = { method, headers: {} }
  if (raw) opts.body = raw
  else if (body !== undefined) {
    opts.body = JSON.stringify(body)
    opts.headers['content-type'] = 'application/json'
  }
  const r = await fetch(`http://127.0.0.1:${side.port}${url}`, opts)
  const text = await r.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = r.headers.get('content-type')?.includes('html') ? `<html ${text.length > 1000 ? 'long' : 'short'}>` : text
  }
  return { status: r.status, body: json }
}

function norm(v, side) {
  let s = JSON.stringify(v)
  s = s.split(side.vault).join('<vault>').split(side.data).join('<data>')
  s = s.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (m) => (Date.now() - new Date(m).getTime() < 3600_000 ? '<now>' : m))
  s = s.replace(/([:\[,])1[78]\d{11}(?=[,\]}])/g, '$1"<ms>"').replace(/1[78]\d{11}/g, '<ms>')
  // The folder for history is named after a hash of the notes folder's path: it must be the same hash as before.
  const hash = crypto.createHash('sha1').update(side.vault).digest('hex').slice(0, 8)
  s = s.split(`Notes ${hash}`).join('Notes <hash of the path>')
  s = s.replace(/"version":"[0-9a-f]{16}"/g, '"version":"<v>"')
  s = s.replace(/(-)[0-9a-f]{6}(\.png)/g, '$1<rand>$2')
  return JSON.parse(s)
}

let failures = 0
let steps = 0
const ids = { node: {}, rust: {} }
async function step(name, method, url, body, raw) {
  steps++
  const out = {}
  for (const k of ['node', 'rust']) {
    const u = url.replace(/\{(\w+)\}/g, (_m, n) => ids[k][n])
    const b = typeof body === 'function' ? body(k) : body
    const r = await call(sides[k], method, u, b, raw)
    out[k] = r
  }
  for (const k of ['node', 'rust']) {
    // New notes get random ids on each side: remember them and hide them.
    const found = JSON.stringify(out[k].body).match(/"id":"([0-9a-f]{10})"/g) || []
    let s = JSON.stringify(norm(out[k].body, sides[k]))
    for (const m of found) {
      const id = m.slice(6, -1)
      if (!['0123456789', '12e45abcde', 'inbox00001', 'day0000001', 'scr0000001'].includes(id)) s = s.split(id).join('<id>')
    }
    out[k].norm = { status: out[k].status, body: JSON.parse(s) }
  }
  const a = JSON.stringify(out.node.norm)
  const b = JSON.stringify(out.rust.norm)
  if (a !== b) {
    failures++
    let i = 0
    while (a[i] === b[i]) i++
    console.log(`\n✗ ${name}\n  node: …${a.slice(Math.max(0, i - 200), i + 300)}\n  rust: …${b.slice(Math.max(0, i - 200), i + 300)}`)
  } else console.log(`✓ ${name}`)
  return out
}
const noteId = (out, k) => out[k].body.note.id

let r = await step('state', 'GET', '/api/state')
r = await step('create note', 'POST', '/api/notes', { title: 'Test: A/B', folder: 'projects/new one', content: 'Hello [[Old]]', tags: ['x'], type: 'article', source: 'https://a.b' })
for (const k of ['node', 'rust']) ids[k].a = noteId(r, k)
r = await step('create same title', 'POST', '/api/notes', { title: 'Test: A/B', folder: 'projects/new one' })
r = await step('create plain', 'POST', '/api/notes', { title: '  ', content: null, id: 'inbox00001' })
for (const k of ['node', 'rust']) ids[k].b = noteId(r, k)
await step('rename Old', 'PUT', '/api/notes/12e45abcde', { title: 'New name' })
await step('stale save', 'PUT', '/api/notes/123456789', { content: 'x', base: 'deadbeefdeadbeef' })
r = await step('fresh', 'GET', '/api/notes/123456789/fresh')
await step('save with base', 'PUT', '/api/notes/123456789', (k) => ({ content: 'Changed text', base: r[k].body.note.version }))
await step('properties', 'PUT', '/api/notes/123456789', { properties: { owner: 'Bo', 'a:b': 1, list: ['x', '', 2], title: 'no', gone: null, nested: { q: 1 } } })
await step('same properties again', 'PUT', '/api/notes/123456789', { properties: { owner: 'Bo', 'a b': 1, list: ['x', '2'], nested: { q: 1 } } })
await step('tags, pin, move', 'PUT', '/api/notes/{a}', { tags: ['#y', 'y', ' z '], pinned: false, folder: 'Archive', expires: '2027-01-01', status: '' })
await step('versions', 'GET', '/api/notes/123456789/versions')
await step('missing note', 'PUT', '/api/notes/nope', { content: 'x' })
for (const k of ['node', 'rust']) fs.appendFileSync(path.join(sides[k].vault, 'Inbox/Inbox.md'), '- [ ] Added outside\n')
await step('changed on disk', 'POST', '/api/versions', { versions: { inbox00001: 'old', day0000001: 'x', nope: 'y' } })
await step('folder create', 'POST', '/api/folders', { path: 'area/Sub: one/' })
await step('folder rename', 'PATCH', '/api/folders', { from: 'Archive', to: 'Done/Archive' })
await step('folder rename missing', 'PATCH', '/api/folders', { from: 'Nope', to: 'X' })
await step('delete note', 'DELETE', '/api/notes/{b}')
r = await step('trash', 'GET', '/api/trash')
for (const k of ['node', 'rust']) ids[k].t = r[k].body.items.find((i) => i.title !== 'Old scratch')?.file
await step('trash read', 'GET', '/api/trash/{t}')
await step('restore', 'POST', '/api/trash/{t}/restore')
await step('folder delete', 'DELETE', '/api/folders', { path: 'Done' })
await step('trash after', 'GET', '/api/trash')
await step('empty old', 'POST', '/api/trash/empty', { days: 30 })
await step('empty all', 'POST', '/api/trash/empty', {})
await step('config', 'PUT', '/api/config', { folderTags: { 'Projects/': ['#p', 'p', ''], Empty: [] }, triage: { note: ' Triage/../x.md ', archive: 'A\\B.md', heading: '## Open', position: 'top', addLine: true, strip: [' a', 'a', ''], rules: [{ category: 'Work', note: 'W.md', id: 'r1' }, { tag: '', note: 'x' }, { title: 'T', note: '' }] } })
await step('config attachments in use', 'PUT', '/api/config', { attachments: 'Projects' })
await step('config attachments', 'PUT', '/api/config', { attachments: 'Files' })
await step('attachment', 'POST', '/api/attachments?name=My%20Pic%C3%A9!.PNG&keep=1', undefined, 'abc')
await step('attachment again', 'POST', '/api/attachments?name=My%20Pic%C3%A9!.PNG&keep=1', undefined, 'abc')
await step('attachment random', 'POST', '/api/attachments?name=x.png', undefined, 'abc')
await step('file', 'GET', '/files/Files/My-Pic%C3%A9.png')
await step('hidden file', 'GET', '/files/.margin/config.json')
await step('missing file', 'GET', '/files/nope.png')
await step('guide', 'GET', '/docs/user-guide.html')
await step('missing guide', 'GET', '/docs/nope.html')
await step('unknown api', 'GET', '/api/nope')
await step('page', 'GET', '/tasks/today')
await step('themes', 'GET', '/api/themes')
await step('theme examples', 'GET', '/api/themes/examples')
await step('add theme', 'POST', '/api/themes', { name: 'Mine/: x', theme: { editor: { 'background color': '#000' } } })
await step('add bad theme', 'POST', '/api/themes', { name: 'x', theme: { meta: { 'base theme': 'Nope' } } })
await step('delete theme', 'DELETE', '/api/themes/Mine%20%20x')
await step('todoist', 'GET', '/api/todoist')
await step('todoist tasks', 'GET', '/api/todoist/tasks')
await step('import obsidian', 'POST', '/api/import/obsidian', { source: obsidian, dest: 'From Obsidian' })
await step('import into itself', 'POST', '/api/import/obsidian', (k) => ({ source: sides[k].vault }))
await step('final state', 'GET', '/api/state')

// The files each left behind.
function tree(dir, side) {
  const out = {}
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(d, e.name), r.replace(/^Notes folders\/Notes [0-9a-f]{8}/, 'Notes folders/Notes <hash>'))
      else {
        let text = fs.readFileSync(path.join(d, e.name), 'utf8')
        text = JSON.stringify(norm(text, side))
        const key = r.replace(/^\d{13}-/, '<ms>-').replace(/\/\d{13}\.snapshot$/, '/<ms>.snapshot').replace(/-[0-9a-f]{6}\.png$/, '-<rand>.png').replace(/[0-9a-f]{10}/g, (m) => (['0123456789', '12e45abcde'].includes(m) ? m : '<id>'))
        out[key] = text.replace(/id: [0-9a-f]{10}\\n/g, (m) => (/0123456789|12e45abcde/.test(m) ? m : 'id: <id>\\n')).replace(/\d{13}-/g, '<ms>-')
      }
    }
  }
  walk(dir, '')
  return out
}
for (const what of ['vault', 'data']) {
  const a = tree(sides.node[what], sides.node)
  const b = tree(sides.rust[what], sides.rust)
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] !== b[k]) {
      failures++
      console.log(`\n✗ file ${what}/${k}\n  node: ${a[k]?.slice(0, 600)}\n  rust: ${b[k]?.slice(0, 600)}`)
    }
  }
  console.log(`  ${what}: ${Object.keys(a).length} files compared`)
}

for (const k of ['node', 'rust']) sides[k].server.child.kill()

// An empty notes folder gets the same starter notes (times relative to now, so compared to the minute).
const seeded = {}
for (const [kind, port] of [['node', 4583], ['rust', 4584]]) {
  const vault = path.join(scratch, 'seed-' + kind, 'Notes')
  const data = path.join(scratch, 'seed-' + kind, 'data')
  fs.mkdirSync(vault, { recursive: true })
  const s = await startServer(kind, port, vault, data)
  s.child.kill()
  seeded[kind] = tree(vault, { vault, data })
}
const minute = (t) => t.replace(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}\.\d{3}Z/g, '$1')
for (const k of new Set([...Object.keys(seeded.node), ...Object.keys(seeded.rust)])) {
  if (minute(seeded.node[k] ?? '') !== minute(seeded.rust[k] ?? '')) {
    failures++
    console.log(`\n✗ starter note ${k}\n  node: ${seeded.node[k]?.slice(0, 400)}\n  rust: ${seeded.rust[k]?.slice(0, 400)}`)
  }
}
console.log(`  starter notes: ${Object.keys(seeded.node).length} compared`)
console.log(`\n${steps} requests; ${failures ? `${failures} differences` : 'no differences'}. Scratch folder: ${scratch}`)
process.exit(failures ? 1 : 0)
