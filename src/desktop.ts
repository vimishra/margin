// The desktop app (Tauri, src-tauri/) exposes a few native features to the page. In a browser this is undefined.
// The app tells the page it is there before any of the page's code runs (window.__MARGIN_DESKTOP__), and the bridge
// below turns each feature into a request to the app (invoke) or a message from it (listen).
import { EditorView } from '@codemirror/view'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

export type ContextAction = { type: 'open'; target: string; side?: boolean } | { type: 'search'; query: string } | { type: 'format'; kind: string }

export interface DesktopBridge {
  platform: string
  onCommand(handler: (id: string) => void): () => void
  onContextAction?(handler: (action: ContextAction) => void): () => void
  chooseVault(): Promise<boolean>
  revealVault(): Promise<unknown>
  revealFile(relativePath: string): Promise<unknown>
  /** The ordinary undo of the focused field or editor, as Edit → Undo did before app actions could be undone. */
  nativeUndo?(): Promise<unknown>
  /** Open a note's file in the external editor at a line of its page (from 1), with the command from the settings. */
  openInEditor?(relativePath: string, line: number, command: string): Promise<{ ok: boolean; error?: string }>
  /** Write the note (already laid out in #print-root) straight to a PDF file; absent where the print dialog does it. */
  savePdf?(name: string): Promise<string | null>
  /** The font families installed on this computer, for the font pickers. */
  fonts?(): Promise<string[]>
  /** Ask for a folder; resolves to its path, or null if cancelled. */
  chooseFolder?(title: string): Promise<string | null>
  /** Action id → accelerator, shown next to the menu bar items. */
  setShortcuts?(map: Record<string, string>): void
  /** The keys that open Quick task (`captureTask`) and Quick capture (`capture`) from any app. */
  globalKeys?(): Promise<GlobalKeys>
  setGlobalKey?(id: GlobalKeyId, combo: string): Promise<GlobalKeys>
  /** The system's accent colour as "#rrggbb", or null where there is none. */
  accentColor?(): Promise<string | null>
  onAccent?(handler: (color: string | null) => void): () => void
  /**
   * Linux only: the page's appearance ("system" when it follows the computer) and its background colour, for the
   * title bar and menu bar, which GTK draws.
   */
  setWindowTheme?(mode: 'light' | 'dark' | 'system', color: [number, number, number] | null): void
  /** A system notification (a task's reminder); a click brings the window forward and calls onNotifyClick with the id. */
  notify?(id: string, title: string, body: string): void
  onNotifyClick?(handler: (id: string) => void): () => void
}

declare global {
  interface Window {
    marginDesktop?: DesktopBridge
    __MARGIN_DESKTOP__?: { platform: string }
  }
}

/** A message from the app, with a way to stop listening that works at once (listen itself answers later). */
function on<T>(event: string, handler: (payload: T) => void): () => void {
  let stop: (() => void) | null = null
  let stopped = false
  void listen<T>(event, (e) => handler(e.payload)).then((un) => (stopped ? un() : (stop = un)))
  return () => {
    stopped = true
    stop?.()
  }
}

function tauriBridge(platform: string): DesktopBridge {
  return {
    platform,
    onCommand: (handler) => on<string>('command', handler),
    onContextAction: (handler) => on<ContextAction>('context-action', handler),
    chooseVault: () => invoke<boolean>('choose_vault'),
    revealVault: () => invoke('reveal_vault'),
    revealFile: (path) => invoke('reveal_file', { path }),
    nativeUndo: async () => document.execCommand('undo'),
    openInEditor: (path, line, command) => invoke('open_in_editor', { path, line, command }),
    chooseFolder: (title) => invoke<string | null>('choose_folder', { title }),
    setShortcuts: (map) => void invoke('set_shortcuts', { map }),
    globalKeys: () => invoke<GlobalKeys>('global_keys_get'),
    setGlobalKey: (id, combo) => invoke<GlobalKeys>('global_keys_set', { id, combo }),
    accentColor: () => invoke<string | null>('accent_color'),
    onAccent: (handler) => on<string | null>('accent', handler),
    ...(platform === 'linux' ? { setWindowTheme: (mode, color) => void invoke('set_window_theme', { mode, color }) } satisfies Partial<DesktopBridge> : {}),
    notify: (id, title, body) => void invoke('notify', { id, title, body }),
    // The system's notifications do not report clicks to the app here.
    onNotifyClick: () => () => {},
    fonts: () => invoke<string[]>('fonts'),
  }
}

if (window.__MARGIN_DESKTOP__ && !window.marginDesktop) window.marginDesktop = tauriBridge(window.__MARGIN_DESKTOP__.platform)

export const desktop: DesktopBridge | undefined = window.marginDesktop
export const fileManager = desktop?.platform === 'darwin' ? 'Finder' : 'file manager'

/** The tasks a right-click in the editor is about, for the task items at the top of the desktop menu. */
export interface ContextTasks {
  /** Every one of them ticked or cancelled. */
  allDone: boolean
  allCancelled: boolean
  count: number
}

const TASK_BOX = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([ xX-])\]\s/

/**
 * The tasks under a right-click in the editor: the selected ones when the click is inside a selection, otherwise the
 * line clicked, and then the cursor moves to that line, so the menu's task items act on what was clicked.
 */
export function tasksAt(e: MouseEvent): ContextTasks | undefined {
  const content = (e.target as HTMLElement).closest<HTMLElement>('.cm-content')
  const view = content && EditorView.findFromDOM(content)
  const pos = view?.posAtCoords({ x: e.clientX, y: e.clientY })
  if (!view || pos == null) return undefined
  const { doc, selection } = view.state
  const sel = selection.main
  const inside = !sel.empty && pos >= sel.from && pos <= sel.to
  const first = doc.lineAt(inside ? sel.from : pos).number
  const last = doc.lineAt(inside ? sel.to : pos).number
  const boxes: string[] = []
  for (let n = first; n <= last; n++) {
    const m = TASK_BOX.exec(doc.line(n).text)
    if (m) boxes.push(m[1])
  }
  if (!boxes.length) return undefined
  if (!inside && !(sel.empty && doc.lineAt(sel.head).number === first)) view.dispatch({ selection: { anchor: pos } })
  return { allDone: boxes.every((b) => b !== ' '), allCancelled: boxes.every((b) => b === '-'), count: boxes.length }
}

/** The text selected where the pointer is: in a field, or in the page (the editor's selection is the page's). */
function selectedText(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
  return window.getSelection()?.toString() ?? ''
}

const external = (url: string) => /^(https?|mailto):/i.test(url) && !url.startsWith(location.origin)

if (desktop) {
  // The right-click menu is the app's own: the page says what is under the pointer (a note link, a web link, the
  // editor, tasks), and the app shows the menu. A right-click the page answers with its own menu (a task in the Tasks
  // view) gets no system menu as well.
  let context: { editor?: boolean; note?: string; href?: string; tasks?: ContextTasks } = {}
  window.addEventListener(
    'contextmenu',
    (e) => {
      const el = e.target as HTMLElement
      const note = el.closest<HTMLElement>('[data-target]')?.dataset.target
      const href = el.closest<HTMLElement>('[data-href]')?.dataset.href ?? el.closest<HTMLAnchorElement>('a[href]')?.getAttribute('href') ?? undefined
      const editor = !!el.closest('.cm-content')
      context = { editor, note, href: href ? (/^[a-z][a-z0-9+.-]*:/i.test(href) ? href : /^www\./i.test(href) ? 'https://' + href : href) : undefined, tasks: editor ? tasksAt(e) : undefined }
    },
    true,
  )
  window.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return
    e.preventDefault()
    const el = e.target as HTMLElement
    const editable = !!el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')
    void invoke('context_menu', { ctx: { ...context, editable, selection: selectedText(el).slice(0, 400) } })
  })

  // Web links open in the default browser, the guides in their own window.
  const open = (url: string) => {
    const doc = /\/docs\/([\w-]+)\.html/.exec(url)
    if (url.startsWith(location.origin) && doc) void invoke('open_doc', { page: doc[1] })
    else void invoke('open_external', { url: external(url) ? url : new URL(url, location.origin).href })
  }
  window.open = ((url?: string | URL) => {
    if (url) open(String(url))
    return null
  }) as typeof window.open
  document.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest?.<HTMLAnchorElement>('a[href]')
    if (!a || e.defaultPrevented) return
    if (a.target === '_blank' || external(a.href)) {
      e.preventDefault()
      open(a.href)
    }
  })
  // The print dialog (Export as PDF: choose "Save as PDF" there).
  window.print = () => void invoke('print_page')

  // The window is moved by its sidebar, tab bar and note bar, as by a title bar (they stand in for one); a double
  // click there zooms it, as the system does.
  const DRAG = '.sidebar, .tabbar, .note-bar'
  const NO_DRAG = 'button, input, textarea, select, a, .tab, .side-scroll, .seg, [contenteditable], .cm-editor'
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    const el = e.target as HTMLElement
    if (!el.closest?.(DRAG) || el.closest(NO_DRAG)) return
    if (e.detail === 2) void getCurrentWindow().toggleMaximize()
    else void getCurrentWindow().startDragging()
  })

  // The page's saved settings from the Electron version of Margin come across once, the first time.
  const MIGRATED = 'margin.fromElectron'
  try {
    if (!localStorage.getItem(MIGRATED)) {
      void invoke<Record<string, string>>('legacy_storage').then((saved) => {
        localStorage.setItem(MIGRATED, String(Date.now()))
        const keys = Object.keys(saved).filter((k) => k !== MIGRATED)
        if (!keys.length) return
        for (const k of keys) localStorage.setItem(k, saved[k])
        location.reload()
      })
    }
  } catch {
    /* no local storage: nothing to bring across */
  }

  // Shown once the page has drawn itself (the app keeps the window hidden until then, to avoid a white flash).
  const ready = () => {
    const root = document.getElementById('root')
    if (!root?.childElementCount) return void setTimeout(ready, 50)
    // Not on an animation frame: a hidden window gets none, and the window is hidden until this arrives.
    setTimeout(() => void invoke('page_ready', { summary: `${document.title} | ${document.querySelectorAll('.sidebar').length} sidebar | ${location.pathname}${location.hash}` }), 0)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready)
  else ready()
}

if (desktop) document.documentElement.classList.add('desktop', `desktop-${desktop.platform}`)

export type GlobalKeyId = 'captureTask' | 'capture'
/** Combos in the page's form ("Ctrl+Alt+Space"); '' is off. `status` says whether the system accepted each one. */
export interface GlobalKeys {
  keys: Record<GlobalKeyId, string>
  defaults: Record<GlobalKeyId, string>
  status: Partial<Record<GlobalKeyId, 'on' | 'off' | 'refused'>>
}
