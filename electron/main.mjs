// Desktop shell: runs the same file-backed server as `npm start` inside the app
// and shows it in a native window with a menu, standard shortcuts and a notes-folder picker.
import { app, BrowserWindow, Menu, Notification, clipboard, dialog, globalShortcut, ipcMain, session, shell, systemPreferences } from 'electron'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openInEditor } from './externalEditor.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const isMac = process.platform === 'darwin'
// A fixed port keeps the app's origin stable, which is what the saved settings are tied to.
const BASE_PORT = 43117
const iconPath = path.join(here, '..', 'build', 'icon.png')
// Run from source there is no app bundle to carry the name and icon, so set them here.
app.setName('Margin')
const configFile = () => path.join(app.getPath('userData'), 'config.json')

let win = null
let origin = ''
let vault = ''
// The notes folder and port as given when the app was started (normally neither). Start-up sets both for the
// built-in server, and a restarted app inherits them, so they are put back before restarting (see chooseVault).
const startedWith = { VAULT_DIR: process.env.VAULT_DIR, PORT: process.env.PORT }

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8'))
  } catch {
    return {}
  }
}

function writeConfig(patch) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true })
  fs.writeFileSync(configFile(), JSON.stringify({ ...readConfig(), ...patch }, null, 2))
}

function vaultDir() {
  if (process.env.VAULT_DIR) return path.resolve(process.env.VAULT_DIR)
  const saved = readConfig().vaultDir
  if (saved) return saved
  // Run from the project folder: keep using the project's vault. Installed app: a folder in Documents.
  return app.isPackaged ? path.join(os.homedir(), 'Documents', 'Margin') : path.join(here, '..', 'vault')
}

function freePort(port, attempts = 20) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', () => (attempts > 0 ? resolve(freePort(port + 1, attempts - 1)) : reject(new Error('No free port'))))
    probe.once('listening', () => probe.close(() => resolve(port)))
    probe.listen(port, '127.0.0.1')
  })
}

// The guides open in a plain window of their own, reused between the two.
let docWin = null
function openDoc(page) {
  const url = `${origin}/docs/${page}.html`
  if (docWin && !docWin.isDestroyed()) {
    docWin.loadURL(url)
    docWin.show()
    docWin.focus()
    return
  }
  docWin = new BrowserWindow({ width: 940, height: 860, minWidth: 480, minHeight: 360, title: 'Margin', icon: iconPath, webPreferences: { contextIsolation: true, nodeIntegration: false } })
  docWin.on('closed', () => (docWin = null))
  const outside = (target) => !target.startsWith(`${origin}/docs/`)
  docWin.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^(https?|mailto):/i.test(target) && outside(target)) shell.openExternal(target)
    else if (!outside(target)) docWin.loadURL(target)
    return { action: 'deny' }
  })
  docWin.webContents.on('will-navigate', (event, target) => {
    if (!outside(target)) return
    event.preventDefault()
    if (/^(https?|mailto):/i.test(target)) shell.openExternal(target)
  })
  docWin.loadURL(url)
}

/** Open the find bar of the guide window (Edit → Find… while a guide is in front). */
function findInGuide() {
  const run = () => docWin?.webContents.executeJavaScript('window.marginFind && window.marginFind()').catch(() => {})
  if (docWin && !docWin.isDestroyed()) {
    docWin.show()
    docWin.focus()
    run()
  } else {
    openDoc('user-guide')
    docWin.webContents.once('did-finish-load', run)
  }
}

// The task lister for the terminal ships inside the app. This shows where it is and can link it into
// ~/.local/bin as "margin-tasks": a folder the user owns, so no password is needed.
// The folder of HTML and PDF copies of the guides, for printing. It ships inside the app (and in the installer's window).
async function printableGuides() {
  const dir = app.isPackaged ? path.join(process.resourcesPath, 'Documentation') : path.join(here, '..', 'build', 'Documentation')
  if (!fs.existsSync(dir)) {
    dialog.showMessageBox(win, { type: 'info', message: 'The printable guides are not here', detail: 'They come with the installed app. When running from the source folder, make them with: npm run docs:pdf' })
    return
  }
  const failed = await shell.openPath(dir)
  if (failed) dialog.showMessageBox(win, { type: 'error', message: 'Could not open the guides folder', detail: failed })
}

async function commandLineTool() {
  const script = app.isPackaged ? path.join(process.resourcesPath, 'tools', 'margin_tasks.py') : path.join(here, '..', 'tools', 'margin_tasks.py')
  if (!fs.existsSync(script)) return void dialog.showMessageBox(win, { type: 'warning', message: 'The command-line tool is missing from this copy of Margin.', detail: script })
  const windows = process.platform === 'win32'
  const bin = path.join(os.homedir(), '.local', 'bin')
  const target = path.join(bin, 'margin-tasks')
  const command = windows ? `python "${script}" today` : `mkdir -p ~/.local/bin && ln -sf "${script}" ~/.local/bin/margin-tasks`
  let linked = false
  try {
    linked = fs.realpathSync(target) === fs.realpathSync(script)
  } catch {}
  const onPath = 'If "margin-tasks" is not found afterwards, ~/.local/bin is not on your path yet. Add it once:\n' +
    '  zsh or bash:  echo \'export PATH="$HOME/.local/bin:$PATH"\' >> ~/.zshrc\n' +
    '  fish:  fish_add_path ~/.local/bin\nthen open a new Terminal window.'
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    message: 'margin-tasks: your tasks in the terminal',
    detail:
      'Lists the same tasks as the Tasks view, for scripts and automation. It only reads your notes and needs Python 3.\n\n' +
      `Run it directly:\npython3 "${script}" today\n\n` +
      (windows
        ? ''
        : (linked ? 'It is installed as "margin-tasks" in ~/.local/bin.' : 'Install puts a link named "margin-tasks" in ~/.local/bin, a folder of your own, so no password is needed. The same thing as a command:\n' + command) +
          `\n\nThe link keeps working after Margin is updated.\n\n${onPath}\n\n`) +
      'See "Tasks from the command line" in the user guide for every option.',
    buttons: windows ? ['Copy command', 'Show file', 'Close'] : [linked ? 'Reinstall' : 'Install', 'Copy command', 'Show in Finder', 'Close'],
    defaultId: 0,
    cancelId: windows ? 2 : 3,
  })
  if (windows) {
    if (response === 0) clipboard.writeText(command)
    else if (response === 1) shell.showItemInFolder(script)
    return
  }
  if (response === 1) clipboard.writeText(command)
  else if (response === 2) shell.showItemInFolder(script)
  else if (response === 0) {
    try {
      fs.mkdirSync(bin, { recursive: true })
      // Replace an older link of ours, but never a real file someone put there.
      let existing = null
      try {
        existing = fs.lstatSync(target)
      } catch {}
      if (existing && !existing.isSymbolicLink()) throw new Error(`${target} already exists and is not a link. Move it away and try again.`)
      if (existing) fs.unlinkSync(target)
      fs.symlinkSync(script, target)
      dialog.showMessageBox(win, { type: 'info', message: 'Installed margin-tasks', detail: `Open a new Terminal window and run:\nmargin-tasks today\n\n${onPath}` })
    } catch (e) {
      dialog.showMessageBox(win, { type: 'error', message: 'Could not install margin-tasks', detail: `${e.message}\n\nYou can run this in Terminal instead:\n${command}` })
    }
  }
}

const send = (id) => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.send('command', id)
}

async function chooseVault() {
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose your notes folder',
    message: 'Margin keeps every note as a markdown file in this folder.',
    defaultPath: vault,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Use this folder',
  })
  if (result.canceled || !result.filePaths[0] || result.filePaths[0] === vault) return false
  writeConfig({ vaultDir: result.filePaths[0] })
  // Started with VAULT_DIR (testing), that folder wins over the saved one, so say so rather than restart into it again.
  if (startedWith.VAULT_DIR) {
    await dialog.showMessageBox(win, {
      type: 'info',
      message: 'The folder is saved for next time',
      detail: `Margin was started with VAULT_DIR set, which takes precedence. Start it without VAULT_DIR to use ${result.filePaths[0]}.`,
    })
    return false
  }
  // Restart into the new folder. The restarted app inherits this one's environment, which still names the old
  // folder and port, so put those back as they were at start-up first; otherwise it reopens the old folder.
  for (const [key, value] of Object.entries(startedWith)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  app.relaunch()
  app.exit(0)
  return true
}

// Keys that open Quick task and Quick capture from any app. Saved with the app's own settings (config.json), not
// the page's, so they work from start-up; written in the page's combo form ("Ctrl+Alt+Space", "Mod" being ⌘ on a
// Mac and Ctrl elsewhere). '' turns one off. Settings → Shortcuts changes them through `globalKeys:set`.
const GLOBAL_DEFAULTS = {
  captureTask: isMac ? 'Ctrl+Alt+Space' : 'Mod+Alt+Space',
  capture: isMac ? 'Ctrl+Alt+N' : 'Mod+Alt+N',
}
let globalStatus = {}
const globalKeys = () => ({ ...GLOBAL_DEFAULTS, ...(readConfig().globalKeys || {}) })
const toAccelerator = (combo) =>
  combo
    .split('+')
    .map((part, i, all) => (part === '' && i === all.length - 1 ? 'Plus' : part === 'Mod' ? 'CmdOrCtrl' : part === 'Ctrl' ? 'Control' : part))
    .join('+')
function registerGlobalKeys() {
  globalShortcut.unregisterAll()
  globalStatus = {}
  for (const [id, combo] of Object.entries(globalKeys())) {
    if (!combo) {
      globalStatus[id] = 'off'
      continue
    }
    let ok = false
    try {
      ok = globalShortcut.register(toAccelerator(combo), () => send(id))
    } catch {
      /* not a key the system accepts */
    }
    // Refused when another app (or the system) already holds the key.
    globalStatus[id] = ok ? 'on' : 'refused'
  }
}
const globalKeysState = () => ({ keys: globalKeys(), defaults: GLOBAL_DEFAULTS, status: globalStatus })

// Shortcuts are handled by the page (so they can be customised in Settings). The menu shows the
// current keys; until the page reports them, these defaults are shown.
let accelerators = {
  search: 'CmdOrCtrl+K', back: 'CmdOrCtrl+[', forward: 'CmdOrCtrl+]', home: 'CmdOrCtrl+Shift+H', daily: 'CmdOrCtrl+D',
  calendar: 'CmdOrCtrl+Shift+L', all: 'CmdOrCtrl+Shift+A', prevTab: 'CmdOrCtrl+Shift+[', nextTab: 'CmdOrCtrl+Shift+]',
  closeTab: 'CmdOrCtrl+W', new: 'CmdOrCtrl+N', capture: 'CmdOrCtrl+Shift+C', captureTask: 'CmdOrCtrl+Alt+C', scratch: 'CmdOrCtrl+Alt+N',
  canvas: 'CmdOrCtrl+Shift+N', meeting: 'CmdOrCtrl+Shift+M', expdf: 'CmdOrCtrl+P', prefs: 'CmdOrCtrl+,', tasks: 'CmdOrCtrl+Shift+T', journal: 'CmdOrCtrl+J',
  h1: 'CmdOrCtrl+1', h2: 'CmdOrCtrl+2', h3: 'CmdOrCtrl+3', h4: 'CmdOrCtrl+4', h5: 'CmdOrCtrl+5', mdlink: 'CmdOrCtrl+L',
  foldToggle: "CmdOrCtrl+'", fold: 'CmdOrCtrl+Alt+Up', unfold: 'CmdOrCtrl+Alt+Down',
}

function buildMenu() {
  const cmd = (label, id) => ({ label, accelerator: accelerators[id] || undefined, registerAccelerator: false, click: () => send(id) })
  // A formatting command with no app-wide shortcut: sent to the note's editor, as from the right-click menu.
  const fmt = (label, kind, accelerator) => ({ label, accelerator, registerAccelerator: false, click: () => win?.webContents.send('context-action', { type: 'format', kind }) })
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              cmd('Settings…', 'prefs'),
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        cmd('New Note', 'new'),
        cmd('New Canvas', 'canvas'),
        cmd('New Scratch Note', 'scratch'),
        cmd('New Meeting Note', 'meeting'),
        cmd('New Person Note', 'person'),
        cmd('New from Template…', 'template'),
        cmd('New Research Note', 'article'),
        cmd('New Notebook', 'folder'),
        { type: 'separator' },
        cmd('Quick Capture', 'capture'),
        cmd('Quick Task', 'captureTask'),
        { type: 'separator' },
        cmd('Export as PDF…', 'expdf'),
        cmd('Export as Markdown', 'exmd'),
        cmd('Export as HTML', 'exhtml'),
        cmd('Export as Word', 'exdoc'),
        { type: 'separator' },
        cmd('Open in External Editor', 'externalEditor'),
        { type: 'separator' },
        cmd('Import from Obsidian…', 'import'),
        { label: 'Choose Notes Folder…', click: () => chooseVault() },
        { label: isMac ? 'Show Notes Folder in Finder' : 'Open Notes Folder', click: () => shell.openPath(vault) },
        { type: 'separator' },
        cmd('Close Tab', 'closeTab'),
        { label: 'Close Window', role: 'close', accelerator: 'CmdOrCtrl+Shift+W' },
        ...(isMac ? [] : [{ type: 'separator' }, cmd('Settings…', 'prefs'), { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // Undo goes through the page first: right after a move (a task to a day or a note) it undoes the move;
        // otherwise the page asks for the ordinary undo (edit:undo), which is what the role did.
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('appUndo') },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' }] : []),
        { role: 'delete' },
        { role: 'selectAll' },
        { type: 'separator' },
        // Find in whatever is in front: the note or list in the main window, or the guide in the guide window.
        // The key itself is handled by each page (so it can be customised and reach the editor), hence not registered.
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', registerAccelerator: false, click: (_item, focused) => (focused && focused === docWin ? findInGuide() : send('find')) },
      ],
    },
    // Markdown formatting for the note being edited, the same commands as the right-click menu. Each goes to the
    // editor of the active pane; with no note open it does nothing. Keys are shown, not registered: the page handles them.
    {
      label: 'Format',
      submenu: [
        fmt('Bold', 'bold', 'CmdOrCtrl+B'),
        fmt('Italic', 'italic', 'CmdOrCtrl+I'),
        fmt('Strikethrough', 'strike'),
        cmd('Highlight', 'highlight'),
        fmt('Inline Code', 'code'),
        { type: 'separator' },
        cmd('Heading 1', 'h1'),
        cmd('Heading 2', 'h2'),
        cmd('Heading 3', 'h3'),
        cmd('Heading 4', 'h4'),
        cmd('Heading 5', 'h5'),
        { type: 'separator' },
        cmd('Bulleted List', 'bullet'),
        cmd('Numbered List', 'numbered'),
        cmd('Task List', 'task'),
        fmt('Quote', 'quote'),
        fmt('Code Block', 'codeblock'),
        { type: 'separator' },
        fmt('Link to a Note', 'wikilink', 'CmdOrCtrl+Shift+K'),
        cmd('Web Link', 'mdlink'),
        fmt('Table', 'table'),
        fmt('Math', 'math'),
        fmt('Divider', 'divider'),
        { type: 'separator' },
        fmt("Today's Date", 'date'),
        fmt('Current Time', 'time'),
        { type: 'separator' },
        cmd('Tick or Untick Task', 'done'),
        cmd('Cancel or Reopen Task', 'taskCancel'),
        cmd('Move Task to Today', 'taskToday'),
        cmd('Task When…', 'taskWhen'),
        cmd('Task Due Date…', 'taskDue'),
        cmd('Change Task Priority', 'taskPriority'),
        cmd('Move Task to a Note', 'taskMove'),
        cmd('Move Task to a Note You Pick…', 'taskMoveTo'),
        cmd("Move Task to a Day's Note…", 'taskToDay'),
        { type: 'separator' },
        cmd('Fold or Unfold', 'foldToggle'),
        cmd('Fold', 'fold'),
        cmd('Unfold', 'unfold'),
        cmd('Fold All', 'foldAll'),
        cmd('Unfold All', 'unfoldAll'),
        cmd('Fold Below This Level', 'foldBelow'),
        cmd('Fold to Level 1', 'foldLevel1'),
        cmd('Fold to Level 2', 'foldLevel2'),
        cmd('Fold to Level 3', 'foldLevel3'),
      ],
    },
    {
      label: 'View',
      submenu: [
        cmd('Toggle Sidebar', 'sidebar'),
        cmd('Toggle Backlinks Pane', 'pane'),
        cmd('Switch Writing / Reading', 'mode'),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'reload', accelerator: 'CmdOrCtrl+Alt+R' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        cmd('Search and Switch…', 'search'),
        { type: 'separator' },
        cmd('Back', 'back'),
        cmd('Forward', 'forward'),
        { type: 'separator' },
        cmd('Home', 'home'),
        cmd("Today's Daily Note", 'daily'),
        cmd('Journal', 'journal'),
        cmd('Calendar', 'calendar'),
        cmd('All Notes', 'all'),
        cmd('Tasks', 'tasks'),
        cmd('Research', 'research'),
        cmd('Scratch', 'goscratch'),
        { type: 'separator' },
        cmd('Previous Tab', 'prevTab'),
        cmd('Next Tab', 'nextTab'),
        cmd('Switch to the Other Pane', 'otherPane'),
      ],
    },
    // No "Close" here: ⌘W belongs to Close Tab unless the user reassigns it.
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [])] },
    {
      role: 'help',
      submenu: [
        { label: 'User Guide', click: () => openDoc('user-guide') },
        { label: 'Theory of Operations', click: () => openDoc('operations') },
        { label: 'Triage Guide', click: () => openDoc('triage') },
        { label: 'Design Guide', click: () => openDoc('design') },
        { label: 'Printable Guides…', click: () => printableGuides() },
        { type: 'separator' },
        cmd('Keyboard Shortcuts', 'help'),
        { type: 'separator' },
        { label: 'Command-Line Tool…', click: () => commandLineTool() },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  const { bounds: saved, maximized } = readConfig()
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    ...(saved || {}),
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Margin',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 15 },
    backgroundColor: '#f9f9fb',
    icon: iconPath,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, spellcheck: true },
  })
  // Shown once its first frame is drawn, to avoid a white flash. Under Wayland (Linux, Crostini's terminal) a hidden
  // window is never drawn, so that never comes: it is shown when the page has loaded, or after two seconds, anyway.
  const show = () => {
    if (!win || win.isDestroyed() || win.isVisible()) return
    if (maximized) win.maximize()
    win.show()
  }
  win.once('ready-to-show', show)
  win.webContents.once('did-finish-load', show)
  setTimeout(show, 2000)
  // The normal size is kept, with whether it was maximized: saving a maximized window's size made it open oversized.
  win.on('close', () => writeConfig({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }))
  win.on('closed', () => (win = null))
  // Mouse back/forward buttons on Windows and Linux, and three-finger swipes on a Mac trackpad.
  win.on('app-command', (_e, command) => {
    if (command === 'browser-backward') send('back')
    else if (command === 'browser-forward') send('forward')
  })
  win.on('swipe', (_e, direction) => {
    if (direction === 'left') send('back')
    else if (direction === 'right') send('forward')
  })

  // Web links open in the default browser; only the app itself and its attachments load in app windows.
  const external = (url) => /^(https?|mailto):/i.test(url) && !url.startsWith(origin)
  win.webContents.setWindowOpenHandler(({ url }) => {
    const doc = url.startsWith(`${origin}/docs/`) && /\/docs\/([\w-]+)\.html/.exec(url)
    if (doc) {
      openDoc(doc[1])
      return { action: 'deny' }
    }
    if (external(url)) shell.openExternal(url)
    return { action: url.startsWith(origin) ? 'allow' : 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(origin)) return
    event.preventDefault()
    if (external(url)) shell.openExternal(url)
  })
  // Right-click menu. The page says what was clicked (a note link, the editor); Electron supplies
  // the spelling suggestions and the standard editing commands.
  win.webContents.on('context-menu', async (_event, p) => {
    let ctx = {}
    try {
      ctx = (await win.webContents.executeJavaScript('window.__marginContext ? window.__marginContext() : null')) || {}
    } catch {
      /* page not ready: show the basic menu */
    }
    // The page showed its own menu (a task in the Tasks view).
    if (ctx.handled) return
    const act = (action) => () => win.webContents.send('context-action', action)
    const sep = { type: 'separator' }
    const items = []

    if (p.misspelledWord) {
      for (const word of p.dictionarySuggestions.slice(0, 6)) items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) })
      if (!p.dictionarySuggestions.length) items.push({ label: 'No Guesses Found', enabled: false })
      items.push({ label: `Learn “${p.misspelledWord}”`, click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, sep)
    }

    // On a task line (or a selection of tasks), what can be done to the task comes first.
    if (ctx.tasks) {
      const t = ctx.tasks
      const task = (label, kind) => ({ label, accelerator: accelerators[kind] || undefined, registerAccelerator: false, click: act({ type: 'format', kind }) })
      const several = t.count > 1 ? ' Tasks' : ''
      items.push(
        ...(t.allCancelled ? [task(`Reopen${several || ' Task'}`, 'taskCancel')] : [task(t.allDone ? 'Mark as Not Done' : 'Mark as Done', 'done'), task(`Cancel${several || ' Task'}`, 'taskCancel')]),
        sep,
        task('Move to Today', 'taskToday'),
        task('When…', 'taskWhen'),
        task('Due Date…', 'taskDue'),
        task('Change Priority', 'taskPriority'),
        task('Move to a Note', 'taskMove'),
        task('Move to a Note You Pick…', 'taskMoveTo'),
        task("Move to a Day's Note…", 'taskToDay'),
        sep,
      )
    }

    if (ctx.note) {
      items.push({ label: `Open “${ctx.note}”`, click: act({ type: 'open', target: ctx.note }) }, { label: 'Open to the Side', click: act({ type: 'open', target: ctx.note, side: true }) }, sep)
    }
    const link = ctx.href || (p.linkURL && !p.linkURL.startsWith(origin) ? p.linkURL : '')
    if (link) {
      items.push(
        { label: 'Open Link', click: () => (/^(https?|mailto):/i.test(link) ? shell.openExternal(link) : shell.openExternal(new URL(link, origin).href)) },
        { label: 'Copy Link', click: () => clipboard.writeText(link) },
        sep,
      )
    }
    if (p.mediaType === 'image') {
      items.push({ label: 'Copy Image', click: () => win.webContents.copyImageAt(p.x, p.y) }, sep)
    }

    const selection = p.selectionText.trim()
    if (selection) {
      const short = selection.length > 28 ? selection.slice(0, 27) + '…' : selection
      if (isMac) items.push({ label: `Look Up “${short}”`, click: () => win.webContents.showDefinitionForSelection() })
      items.push({ label: `Search Notes for “${short}”`, click: act({ type: 'search', query: selection.slice(0, 80) }) }, sep)
    }

    if (p.isEditable) {
      items.push({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste })
      if (ctx.editor) items.push({ role: 'pasteAndMatchStyle', label: 'Paste as Plain Text', enabled: p.editFlags.canPaste })
      items.push({ role: 'selectAll' })
    } else if (selection) {
      items.push({ role: 'copy' })
    }

    if (ctx.editor) {
      const format = (label, kind, accelerator) => ({ label, accelerator, registerAccelerator: false, click: act({ type: 'format', kind }) })
      items.push(
        sep,
        {
          label: 'Format',
          submenu: [format('Bold', 'bold', 'CmdOrCtrl+B'), format('Italic', 'italic', 'CmdOrCtrl+I'), format('Strikethrough', 'strike'), format('Highlight', 'highlight', accelerators.highlight), format('Inline Code', 'code')],
        },
        {
          label: 'Paragraph',
          submenu: [
            format('Heading 1', 'h1', accelerators.h1),
            format('Heading 2', 'h2', accelerators.h2),
            format('Heading 3', 'h3', accelerators.h3),
            format('Heading 4', 'h4', accelerators.h4),
            format('Heading 5', 'h5', accelerators.h5),
            sep,
            format('Bulleted List', 'bullet', accelerators.bullet),
            format('Numbered List', 'numbered', accelerators.numbered),
            format('Task List', 'task', accelerators.task),
            format('Tick or Untick Task', 'done', accelerators.done),
            format('Cancel or Reopen Task', 'taskCancel', accelerators.taskCancel),
            format('Quote', 'quote'),
            format('Code Block', 'codeblock'),
          ],
        },
        {
          label: 'Insert',
          submenu: [format('Link to a Note', 'wikilink', 'CmdOrCtrl+Shift+K'), format('Web Link', 'link', accelerators.mdlink), format('Table', 'table'), format('Math', 'math'), format('Divider', 'divider'), format("Today's Date", 'date'), format('Current Time', 'time')],
        },
      )
    }

    if (!app.isPackaged) items.push(sep, { label: 'Inspect Element', click: () => win.webContents.inspectElement(p.x, p.y) })
    // No doubled, leading or trailing dividers.
    const tidy = items.filter((item, i) => item.type !== 'separator' || (i > 0 && items[i - 1].type !== 'separator'))
    while (tidy.length && tidy[tidy.length - 1].type === 'separator') tidy.pop()
    if (tidy.length) Menu.buildFromTemplate(tidy).popup({ window: win })
  })

  win.loadURL(origin)

  // For smoke tests: MARGIN_CAPTURE=/path/to.png saves a picture of the window and quits.
  if (process.env.MARGIN_CAPTURE) {
    win.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        fs.writeFileSync(process.env.MARGIN_CAPTURE, (await win.webContents.capturePage()).toPNG())
        app.exit(0)
      }, 2500),
    )
  }
}

// On a Chromebook's Linux (Crostini), Electron would use Wayland, where Margin's window never appears; X11 (which
// Crostini also offers) works. The display system is chosen before this code runs, so Margin starts itself again at
// once with --ozone-platform=x11, before any window or server. A --ozone-platform given by hand is left alone.
const crostini = process.platform === 'linux' && (fs.existsSync('/opt/google/cros-containers') || fs.existsSync('/dev/.cros_milestone'))
// The X server is there when its socket is (DISPLAY ":0" is /tmp/.X11-unix/X0). After a Chromebook restart Crostini's
// X server sometimes does not come back, and Electron then crashes with "Missing X server or $DISPLAY".
const xNumber = /^[^:]*:(\d+)/.exec(process.env.DISPLAY || '')?.[1]
const xRunning = !!xNumber && fs.existsSync(`/tmp/.X11-unix/X${xNumber}`)
const named = process.argv.find((a) => a.startsWith('--ozone-platform'))
if (crostini && !xRunning && (!named || named.endsWith('x11'))) {
  console.error(
    "\n  Margin cannot reach the Linux environment's display (its X server is not running).\n" +
      '  Right-click Terminal on the shelf, choose "Shut down Linux", then open Terminal and Margin again.\n',
  )
}
const needsX11 = crostini && xRunning && !named
if (needsX11) {
  app.relaunch({ args: [...process.argv.slice(1), '--ozone-platform=x11'] })
  app.exit(0)
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => send('focus'))
  app.whenReady().then(async () => {
    vault = vaultDir()
    const port = await freePort(BASE_PORT)
    process.env.VAULT_DIR = vault
    process.env.PORT = String(port)
    // Version history and deleted notes are kept in this app's own folder (its profile, so --user-data-dir moves them).
    process.env.MARGIN_DATA_DIR = app.getPath('userData')
    const server = await import('../server/index.mjs')
    await server.ready
    origin = `http://127.0.0.1:${port}`

    // Lets the font picker in Settings list the fonts installed on this computer.
    const allow = (permission) => ['local-fonts', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission)
    session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => requestingOrigin.startsWith(origin) && allow(permission))
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(wc.getURL().startsWith(origin) && allow(permission)))

    ipcMain.handle('globalKeys:get', () => globalKeysState())
    ipcMain.handle('globalKeys:set', (_e, id, combo) => {
      if (!(id in GLOBAL_DEFAULTS) || typeof combo !== 'string') return globalKeysState()
      const saved = { ...(readConfig().globalKeys || {}) }
      if (combo === GLOBAL_DEFAULTS[id]) delete saved[id]
      else saved[id] = combo
      writeConfig({ globalKeys: saved })
      registerGlobalKeys()
      return globalKeysState()
    })
    ipcMain.on('shortcuts:set', (_e, map) => {
      if (!map || typeof map !== 'object') return
      accelerators = Object.fromEntries(Object.entries(map).filter(([, v]) => typeof v === 'string'))
      buildMenu()
    })
    ipcMain.handle('folder:choose', async (_e, title) => {
      const result = await dialog.showOpenDialog(win, { title: String(title || 'Choose a folder'), properties: ['openDirectory'], buttonLabel: 'Choose' })
      return result.canceled ? null : result.filePaths[0] || null
    })
    // The accent colour chosen in the system's own settings, as "#rrggbb", for the "System" accent.
    const systemAccent = () => {
      try {
        const c = systemPreferences.getAccentColor?.()
        return c ? '#' + c.slice(0, 6) : null
      } catch {
        return null
      }
    }
    ipcMain.handle('accent:get', () => systemAccent())
    systemPreferences.on?.('accent-color-changed', () => win?.webContents.send('accent', systemAccent()))
    // Task reminders from the page, as system notifications. They are kept until closed: one that is garbage
    // collected no longer reports its click.
    const notices = new Set()
    ipcMain.on('notify', (_e, n) => {
      if (!n || !Notification.isSupported()) return
      const notice = new Notification({ title: String(n.title || 'Margin'), body: String(n.body || '') })
      notices.add(notice)
      notice.on('click', () => {
        notices.delete(notice)
        if (!win) return
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        app.focus?.({ steal: true })
        win.webContents.send('notify:click', String(n.id || ''))
      })
      notice.on('close', () => notices.delete(notice))
      notice.show()
    })
    ipcMain.handle('vault:choose', () => chooseVault())
    ipcMain.handle('vault:reveal', () => shell.openPath(vault))
    ipcMain.handle('edit:undo', (e) => e.sender.undo())
    ipcMain.handle('editor:open', (_e, rel, line, template) => openInEditor(vault, rel, line, template))
    ipcMain.handle('vault:reveal-file', (_e, rel) => {
      const file = path.resolve(vault, String(rel))
      if (file.startsWith(vault + path.sep)) shell.showItemInFolder(file)
    })
    ipcMain.handle('pdf:save', async (_e, name) => {
      const safe = String(name || 'note').replace(/[\/\\:*?"<>|]/g, ' ').trim() || 'note'
      const result = await dialog.showSaveDialog(win, {
        title: 'Export as PDF',
        defaultPath: path.join(app.getPath('documents'), `${safe}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      })
      if (result.canceled || !result.filePath) return null
      const data = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
      fs.writeFileSync(result.filePath, data)
      return result.filePath
    })

    if (isMac && !app.isPackaged && fs.existsSync(iconPath)) app.dock.setIcon(iconPath)
    buildMenu()
    createWindow()
    registerGlobalKeys()

    app.on('activate', () => (win ? win.show() : createWindow()))
  })
  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
}
