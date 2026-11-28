// The notes folder (section 3) and saving (section 2.2), seen from the files: what the browser version writes.
import { check, equal, expect, sleep, until } from '../lib/harness.mjs'
import { Web, failShot } from '../lib/web.mjs'
import { exists, files, note, parse, read, write } from '../lib/vault.mjs'

const S = 'Files'
let w
const stamp = { created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z' }

export async function setup(ctx) {
  w = await Web.start(ctx, 'files', (v) => {
    write(v, 'Keeps keys.md', note({ owner: 'Ann', id: 'fxkeys0001', rating: 4, links: ['a', 'b'], tags: ['one'], pinned: true, ...stamp }, 'Body of keeps keys.'))
    write(v, 'Plain title.md', note({ id: 'fxplain001', title: 'Plain title', ...stamp }, 'A plain note.'))
    write(v, 'Projects/Old name.md', note({ id: 'fxrename01', ...stamp }, '## Part\nText of the old name.'))
    write(v, 'Links here.md', note({ id: 'fxlinks001', ...stamp }, 'See [[Old name]], [[Old name|the label]] and [[Old name#Part]].'))
    write(v, 'Delete me.md', note({ id: 'fxdelete01', ...stamp }, 'This note is deleted by a test.'))
    write(v, 'Outside change.md', note({ id: 'fxoutside1', ...stamp }, 'Before the outside change.'))
    write(v, 'Conflict.md', note({ id: 'fxconflict', ...stamp }, 'Conflict start.'))
    write(v, 'No front matter.md', 'Just text, no front matter.\n')
    write(v, '.hidden/Secret.md', note({ id: 'fxsecret01', ...stamp }, 'Hidden note text.'))
  })
}
export const teardown = async () => {
  await w?.stop()
  w = null
}
export const onFail = failShot(() => w)

check(S, 'typing into a note saves it to its file', '2.2, 3.2', async () => {
  await w.openNote('fxkeys0001', 'Body of keeps keys', 'Body of keeps keys.')
  await w.type(' Typed by the test.')
  await w.waitFile('Keeps keys.md', (t) => t.includes('Body of keeps keys. Typed by the test.'), 'the typed text was not saved within 5 s')
})

check(S, 'saving keeps the id and created time, and changes updated', '3.2', async () => {
  const { fields } = parse(read(w.vault, 'Keeps keys.md'))
  equal(fields.id, 'fxkeys0001', 'id')
  equal(new Date(fields.created).toISOString(), stamp.created, 'created')
  expect(fields.updated && fields.updated !== stamp.updated, `updated should change on a save, is ${fields.updated}`)
})

check(S, 'unknown front-matter keys survive a save', '3.2, 21', async () => {
  const { fields } = parse(read(w.vault, 'Keeps keys.md'))
  equal(fields.owner, 'Ann', 'owner')
  equal(String(fields.rating), '4', 'rating')
  equal(fields.links, ['a', 'b'], 'links')
  equal(fields.tags, ['one'], 'tags')
  equal(fields.pinned, 'true', 'pinned')
})

check(S, 'front matter is written in the specified order', '3.2', async () => {
  const { keys } = parse(read(w.vault, 'Keeps keys.md'))
  const order = ['id', 'title', 'type', 'tags', 'pinned', 'created', 'updated', 'expires', 'source', 'status', 'view']
  const known = keys.filter((k) => order.includes(k))
  equal(known, [...known].sort((a, b) => order.indexOf(a) - order.indexOf(b)), 'Margin\'s own keys')
  const lastKnown = Math.max(...known.map((k) => keys.indexOf(k)))
  expect(keys.filter((k) => !order.includes(k)).every((k) => keys.indexOf(k) > lastKnown), `unknown keys should come after Margin's own: ${keys.join(', ')}`)
})

check(S, 'a title key is written only when the file name cannot hold the title', '3.2', async () => {
  await w.openNote('fxplain001', 'A plain note', 'A plain note.')
  await w.type(' Edited.')
  await w.waitFile('Plain title.md', (t, p) => t.includes('A plain note. Edited.') && !('title' in p.fields), 'after a save, "title:" should be gone (the file name holds it)')
})

check(S, 'renaming a note renames its file and rewrites links to it', '3.3, 21', async () => {
  await w.openNote('fxrename01', 'Text of the old name')
  await w.press('F2')
  await sleep(300)
  // A dialog with the name selected, or the title field: either way the name is selected and typing replaces it.
  await w.press('Mod+a')
  await w.type('New name')
  await w.press('Enter')
  await w.waitFile('Projects/New name.md', (t) => t.includes('Text of the old name'), 'no Projects/New name.md after renaming with F2')
  expect(!exists(w.vault, 'Projects/Old name.md'), 'Projects/Old name.md is still there')
  await w.waitFile('Links here.md', (t) => t.includes('[[New name]]') && t.includes('[[New name|the label]]') && t.includes('[[New name#Part]]') && !t.includes('Old name'), 'the links in "Links here" were not rewritten')
})

check(S, 'deleting a note removes its file from the notes folder', '13, 21', async () => {
  await w.openNote('fxdelete01', 'This note is deleted by a test')
  await w.press('Mod+k')
  await sleep(300)
  await w.type('>delete')
  await sleep(500)
  // The command for the current note (section 7 lists "delete" among them), whatever else matches the word.
  expect(await w.browser.clickMatching('^delete\\b[^\\n]*note'), 'no command named "Delete … note" in the palette')
  await sleep(500)
  // A confirmation, when there is one, is answered yes (the browser accepts dialogs; buttons are clicked here).
  for (const label of ['Delete', 'Move to trash', 'OK']) if (exists(w.vault, 'Delete me.md')) await w.browser.clickButton(label)
  await until(() => !exists(w.vault, 'Delete me.md'), 'Delete me.md is still in the notes folder', 4000)
})

check(S, 'nothing but notes, notebooks, attachments and .margin is left in the notes folder', '3.1, 21', async () => {
  const stray = files(w.vault).filter((f) => !f.endsWith('.md') && !f.startsWith('.margin/') && !f.startsWith('attachments/') && !f.startsWith('.hidden/'))
  expect(!stray.length, `unexpected files: ${stray.join(', ')}`)
  const hiddenNew = files(w.vault).filter((f) => /(^|\/)\.[^/]*$/.test(f) && !f.startsWith('.margin/') && !f.startsWith('.hidden/'))
  expect(!hiddenNew.length, `temporary or hidden files left behind: ${hiddenNew.join(', ')}`)
})

check(S, 'a file with no front matter is read as all content', '3.2', async () => {
  await w.route('#/all')
  await w.waitText('No front matter', 'the note "No front matter" is not in All notes')
})

check(S, 'hidden folders are not notes', '3.1', async () => {
  await w.route('#/all')
  await sleep(300)
  expect(!(await w.text()).includes('Secret'), 'a note from .hidden/ is listed')
  await w.press('Mod+k')
  await w.type('Hidden note text')
  await sleep(600)
  expect(!(await w.text()).includes('Secret'), 'search finds a note from .hidden/')
  await w.press('Escape')
})

check(S, 'a note changed by another program is shown changed', '2.2', async () => {
  await w.openNote('fxoutside1', 'Before the outside change')
  const text = read(w.vault, 'Outside change.md').replace('Before the outside change.', 'After the outside change.')
  write(w.vault, 'Outside change.md', text)
  await w.waitText('After the outside change', 'the change made on disk did not show within 15 s', 15000)
})

check(S, 'a save over a newer file is refused and says so; "Use mine" saves it anyway', '2.2', async () => {
  await w.openNote('fxconflict', 'Conflict start', 'Conflict start.')
  write(w.vault, 'Conflict.md', read(w.vault, 'Conflict.md').replace('Conflict start.', 'Conflict start. Written outside.'))
  await w.type(' Typed inside.')
  await w.waitText('changed outside Margin', 'no message saying the note was changed outside Margin', 8000)
  expect(read(w.vault, 'Conflict.md').includes('Written outside.'), 'the newer file was overwritten')
  expect(await w.browser.clickButton('Use mine'), 'no "Use mine" button')
  await w.waitFile('Conflict.md', (t) => t.includes('Typed inside.'), '"Use mine" did not save the refused text')
})
