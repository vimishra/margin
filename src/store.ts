import { create } from 'zustand'
import { useMemo } from 'react'
import type { ReactNode } from 'react'
import { api, isConflict, type TriageConfig, type TriageRule } from './api'
import { shortLinks } from './lib/shortlinks'
import { THEME_VAR_NAMES, themeVars, type ColorTheme } from './lib/themes'
import { withBuiltInThemes } from './lib/builtinThemes'
import { afterTick } from './lib/repeat'
import { addToTop3, takeUnfinishedTop3 } from './lib/top3'
import { desktop } from './desktop'
import type { Note, NotePatch, NoteType, Route } from './types'
import { appendCard } from './lib/canvas'
import { plainTitle, sections, trimLines } from './lib/refactor'
import { clock, displayTitle, isYmd, local, today, parseYmd, ymd, dailyLabel } from './lib/util'
import { INBOX_NOTE_TITLE, TASK_LINE, isInboxNote, notePathKey, isProjectNote, projectsOf, rewriteTask, shortDate, withDetails, type SavedTaskView, type Task, type TaskView } from './lib/tasks'

export interface Toast {
  id: number
  text: string
  action?: { label: string; run: () => void }
  /** Stays until its button or its × is used, for something that must not be missed (a save that was refused). */
  sticky?: boolean
}

export interface MenuItem {
  label?: string
  icon?: ReactNode
  hint?: string
  danger?: boolean
  checked?: boolean
  separator?: boolean
  onSelect?: () => void
}

interface AskOptions {
  title: string
  message?: string
  placeholder?: string
  initial?: string
  confirmLabel?: string
  danger?: boolean
  /** When false the dialog is a plain confirmation. */
  input?: boolean
}

/** edit = live preview (rendered as you type), source = raw markdown, read = read-only page. */
export type Mode = 'edit' | 'source' | 'read'
export type Theme = 'system' | 'light' | 'dark'

export type StyleKey = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'bold' | 'italic'
export interface TextStyle {
  /** Colour in the light theme, or '' to use the theme's normal text colour. */
  color: string
  /** Colour in the dark theme. '' means: a lightened version of the light-theme colour, chosen automatically. */
  darkColor?: string
  /** Size as a percentage of the note text size. */
  size: number
}
export const STYLE_KEYS: [StyleKey, string][] = [
  ['h1', 'Heading 1'],
  ['h2', 'Heading 2'],
  ['h3', 'Heading 3'],
  ['h4', 'Heading 4'],
  ['h5', 'Heading 5'],
  ['bold', 'Bold'],
  ['italic', 'Italic'],
]
export const DEFAULT_STYLES: Record<StyleKey, TextStyle> = {
  h1: { color: '', size: 155 },
  h2: { color: '', size: 130 },
  h3: { color: '', size: 110 },
  h4: { color: '', size: 100 },
  h5: { color: '', size: 100 },
  bold: { color: '', size: 100 },
  italic: { color: '', size: 100 },
}

export interface Settings {
  startPage: 'home' | 'today' | 'last'
  /** Where New note puts a note. (An older 'inbox' choice is read as 'current': the Inbox notebook is for tasks.) */
  newNoteFolder: 'current' | 'root'
  /** The command that opens a note in another editor (desktop app): {file} and {line} are filled in. */
  externalEditor: string
  inboxFolder: string
  weekStart: 'auto' | 'sunday' | 'monday'
  timeFormat: '24' | '12'
  /** The slash command /time writes the time in bold (**16:54**), as a quick capture's timestamp is. */
  boldTime: boolean
  /** How 06/10 is read when typing a date: day first (6 October) or month first (June 10). */
  dayFirst: boolean
  sidebarCalendar: boolean
  /** Leave folders whose name starts with "_" (a tool's own files) out of the sidebar's Notebooks list. */
  hideUnderscoreFolders: boolean
  /** Sidebar sections the user has switched off; see SIDEBAR_SECTIONS. */
  hiddenSections: string[]
  tabs: boolean
  /** Deleted notes older than this many days are removed from the trash for good. 0 keeps them. */
  trashDays: number
  /** At most this many tabs per pane: opening one more closes the least recently used. 0 means no limit. */
  maxTabs: number
  accent: string
  /** The overall style: Margin's own, or one modelled on Bear (warm colours, red accent, rounded font). */
  look: 'margin' | 'bear'
  /** The small bar at the bottom right of a note: open tasks, words, characters, reading time. */
  statusBar: boolean
  /** Colour themes (Bear's format, kept in the notes folder) for the light and the dark appearance; '' for none. */
  themeLight: string
  themeDark: string
  /** Space after each paragraph (each line of a note), in em: 0 for none; Bear's is about 0.4. */
  paragraphSpacing: number
  /** Font family for note text: an installed font's name, or 'system' for the default. */
  font: string
  /** Font family for code, or 'system' for the default monospace. */
  codeFont: string
  fontSize: number
  /** CSS font weight for note text: 400 is regular. */
  fontWeight: number
  styles: Record<StyleKey, TextStyle>
  /** Shortcut overrides by action id; '' turns a shortcut off. See src/shortcuts.ts. */
  shortcuts: Record<string, string>
  lineHeight: number
  /** Width in pixels of each level of list nesting. */
  listIndent: number
  /** How big the dot of a bulleted list item is. */
  bulletSize: 'small' | 'medium' | 'large'
  /** The text cursor in the editor: a thin line, a thicker one, or a block the width of a letter. */
  cursorStyle: 'line' | 'thick' | 'block'
  imageBorder: 'none' | 'hairline' | 'shadow'
  /** Tables are as wide as their contents need, or always the full width of the page. */
  tableWidth: 'fit' | 'full'
  /** Faint vertical lines marking each level of a nested list. */
  indentGuides: boolean
  toolbar: boolean
  spellcheck: boolean
  autoPair: boolean
  /** Show pasted Retina screenshots at the size they were on screen, not at double size. */
  imageActualSize: boolean
  /** Name pasted images after the note they are pasted into. */
  imageNoteName: boolean
  lineNumbers: boolean
  dailyView: 'canvas' | 'page'
  dailyFolder: string
  dailyTemplate: string
  captureTime: boolean
  scratchDays: number
  scratchFolder: string
  templatesFolder: string
  meetingsFolder: string
  /** Date pattern for sub-folders inside the meetings notebook, e.g. YYYY/MMM. Empty for none. */
  meetingsSubfolder: string
  /** Add a link to each new meeting note in today's daily note. */
  meetingLink: boolean
  /** When today's note is created, move the unticked items of the last day's Top 3 into it. */
  carryTop3: boolean
  /** Show go/name and b/123 as links. */
  shortLinks: boolean
  /** Tab and ⇧Tab on a heading line cycle its folding, and the note's, as org-mode does. */
  headingTabFold: boolean
  /** Task filters saved from the Tasks view; they show under Tasks in the sidebar. */
  taskViews: SavedTaskView[]
  /** Write "@done(date)" on a task when it is ticked, for the Logbook. */
  logCompletion: boolean
  /** The sidebar's Today, Anytime and Inbox counts turn red above these numbers; 0 turns the warning off. */
  todayLimit: number
  anytimeLimit: number
  inboxLimit: number
  /** A ticked task (with the lines under it) moves to the end of its list. */
  sinkDoneTasks: boolean
  /** "Archive done tasks in all notes" takes tasks done at least this many days ago. */
  archiveAfterDays: number
  /** The notebook a finished project note is moved into, keeping its own notebook inside it. */
  archiveFolder: string
  /** Notebook for notes about people (1:1s). */
  peopleFolder: string
  /** The tag that marks focus tasks: the few important next actions chosen for the week (without #; '' for none). */
  focusTag: string
}

export const DEFAULT_SETTINGS: Settings = {
  startPage: 'home',
  newNoteFolder: 'current',
  externalEditor: 'neomacsclient -n +{line} {file}',
  inboxFolder: 'Inbox',
  weekStart: 'auto',
  timeFormat: '24',
  boldTime: true,
  dayFirst: true,
  sidebarCalendar: true,
  hideUnderscoreFolders: true,
  hiddenSections: [],
  tabs: true,
  maxTabs: 0,
  trashDays: 0,
  accent: 'sky',
  look: 'margin',
  statusBar: true,
  themeLight: 'Things',
  themeDark: 'Things Dark',
  paragraphSpacing: 0,
  font: 'system',
  codeFont: 'system',
  fontSize: 16,
  fontWeight: 400,
  styles: DEFAULT_STYLES,
  shortcuts: {},
  lineHeight: 1.7,
  listIndent: 28,
  bulletSize: 'medium',
  cursorStyle: 'block',
  imageBorder: 'hairline',
  tableWidth: 'fit',
  indentGuides: true,
  toolbar: true,
  spellcheck: true,
  autoPair: true,
  imageActualSize: true,
  imageNoteName: true,
  lineNumbers: false,
  dailyView: 'canvas',
  dailyFolder: 'Daily',
  dailyTemplate: '',
  captureTime: true,
  scratchDays: 7,
  scratchFolder: 'Scratch',
  templatesFolder: 'Templates',
  meetingsFolder: 'Meetings',
  meetingsSubfolder: 'YYYY/MMM',
  meetingLink: true,
  carryTop3: true,
  shortLinks: true,
  headingTabFold: true,
  taskViews: [],
  logCompletion: true,
  todayLimit: 10,
  anytimeLimit: 25,
  inboxLimit: 10,
  sinkDoneTasks: true,
  archiveAfterDays: 7,
  archiveFolder: 'Archive',
  peopleFolder: 'People',
  focusTag: 'focus',
}

/** Parts of the sidebar that can be switched off in Settings. Home and search always stay. */
export const SIDEBAR_SECTIONS: [string, string][] = [
  ['today', 'Today'],
  ['journal', 'Journal'],
  ['calendar', 'Calendar'],
  ['all', 'All notes'],
  ['tasks', 'Tasks'],
  ['research', 'Research'],
  ['scratch', 'Scratch'],
  ['trash', 'Recently deleted'],
  ['pinned', 'Pinned'],
  ['recent', 'Recent'],
  ['notebooks', 'Notebooks'],
  ['tags', 'Tags'],
]

/** id, name, swatch colour */
export const ACCENTS: [string, string, string][] = [
  // The colour chosen in the computer's own settings. Only offered in the desktop app, which can read it.
  ['system', 'System', ''],
  ['sky', 'Blue', '#255fb3'],
  ['indigo', 'Indigo', '#5b5bd6'],
  ['blue', 'Bright blue', '#2b72d9'],
  ['teal', 'Teal', '#0f8f88'],
  ['green', 'Green', '#2f9150'],
  ['orange', 'Orange', '#d9731b'],
  ['rose', 'Rose', '#d6457a'],
  ['graphite', 'Graphite', '#6b6a66'],
]

const DEFAULT_MONO = "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, monospace"

/** CSS font-family for a font chosen in settings, falling back to the built-in stack. */
/** Bear's own typeface is not available to other apps; these are the closest that come with a Mac or are common. */
export const BEAR_FONT = "'Avenir Next', 'SF Pro Rounded', 'Nunito Sans', 'Nunito', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"

export function fontCss(family: string, mono = false): string {
  const fallback = mono ? DEFAULT_MONO : 'var(--font)'
  if (!family || family === 'system') return fallback
  // Values saved by earlier versions of the setting
  if (family === 'serif') return "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif"
  if (family === 'mono') return DEFAULT_MONO
  return `"${family.replace(/["\\]/g, '')}", ${fallback}`
}

const measured: Record<string, number> = {}
/** Average width in pixels of one character of body text, so "90 characters per line" means what it says. */
export function charWidth(mono: boolean, settings: Settings): number {
  const size = mono ? 14 : settings.fontSize
  const key = `${mono}:${settings.font}:${settings.codeFont}:${size}`
  if (!measured[key]) {
    const sample = 'The quick brown fox jumps over the lazy dog, then stops to read 42 pages of notes.'
    const ctx = document.createElement('canvas').getContext('2d')
    // Canvas cannot resolve CSS variables, so substitute the app's base font stack.
    const base = getComputedStyle(document.documentElement).getPropertyValue('--font')
    const family = (mono ? fontCss(settings.codeFont, true) : fontCss(settings.font)).replace('var(--font)', base)
    if (ctx) {
      ctx.font = `${size}px ${family}`
      measured[key] = ctx.measureText(sample).width / sample.length
    }
    if (!measured[key]) measured[key] = size * (mono ? 0.6 : 0.48)
  }
  return measured[key]
}

/**
 * The widest a page may be for the page width setting (characters per line; 0 is full width):
 * notes, the journal and the task lists all use it, so they line up.
 */
export function pageMaxWidth(width: number, mono: boolean, settings: Settings): number | 'none' {
  return width ? Math.round(width * charWidth(mono, settings)) + 144 : 'none'
}

/** The page width for list pages (the Tasks and Triage views), as a style. */
export function usePageWidthStyle(): { maxWidth: number | 'none' } {
  const width = useStore((s) => s.width)
  const settings = useStore((s) => s.settings)
  return { maxWidth: pageMaxWidth(width, false, settings) }
}

export type PaletteState = null | {
  mode: 'search' | 'move' | 'template' | 'outline' | 'tag' | 'moveTask' | 'moveSection' | 'merge' | 'tabs' | 'triageMove'
  /** For tabs: which pane's tabs to list. */
  pane?: 'main' | 'side'
  noteId?: string
  query?: string
  task?: Task
  /** For triageMove: the task of the triage note to move. */
  triageTask?: import('./lib/triage').TriageTask
  /** For triageMove from Move all: the tasks no rule places (all go to the note picked)… */
  triageTasks?: import('./lib/triage').TriageTask[]
  /** …and the ones rules place, moved with them as one action. */
  triagePlan?: import('./triage').MovePlan[]
  /** For triageMove from F: the focus tag to add as it moves. */
  triageTag?: string
  /** For moveSection: the section's heading line in the page, and its title, to find it again. */
  section?: { line: number; title: string }
}

interface State {
  loaded: boolean
  error: string | null
  vault: string
  /** Where this computer keeps the notes folder's version history and deleted notes (outside the notes folder). */
  local: string
  /** How many notes are in this computer's trash for this notes folder. */
  trashCount: number
  /** Name of the folder inside the vault where images and other files are stored. */
  attachmentsFolder: string
  /** Whether this notes folder lets notes load pictures and embeds from the web (the server's page policy; off unless set). */
  remoteContent: boolean
  /** Tags that notes take on when created in, or moved into, a notebook. Kept in the notes folder's own config. */
  folderTags: Record<string, string[]>
  /** The triage note an outside program writes, from the notes folder's settings (`.margin/config.json`). */
  triage: TriageConfig
  /** The colour themes in the notes folder (.margin/themes), and whether Bear is installed to import more from. */
  colorThemes: ColorTheme[]
  bearInstalled: boolean
  notes: Record<string, Note>
  folders: string[]
  route: Route
  tabs: string[]
  recent: string[]
  sidebar: boolean
  pane: boolean
  /** Page width in characters per line; 0 means use the full width. */
  width: number
  mode: Mode
  theme: Theme
  dirty: boolean
  palette: PaletteState
  /** The quick capture box: closed, or open for a note or for a task. */
  capture: false | 'note' | 'task'
  help: boolean
  prefs: boolean
  /** The colour theme gallery, beside the page: which appearance it is choosing for; '' when closed. */
  themeGallery: '' | 'light' | 'dark'
  /** Note shown in the second pane beside the main view, if any. */
  side: string | null
  /** Notes open as tabs in the side pane. */
  sideTabs: string[]
  /** Share of the width the side pane takes, 0.25 to 0.7. */
  sideWidth: number
  /** Width of the left sidebar in pixels. */
  sidebarWidth: number
  /** The pane that keyboard commands (search, lists, jump to heading) apply to. */
  activePane: 'main' | 'side'
  /** Set when a note is opened from a search result, so it can scroll to the match. */
  /** The day being written in while the journal is open; it is the current note for commands. */
  journalNote: string | null
  /** Where to go in a note that is about to open. `caret` leaves the cursor at the end of the text found, instead of selecting it. */
  jump: { id: string; query: string; terms: string[]; pane?: 'main' | 'side'; caret?: boolean; quiet?: boolean } | null
  settings: Settings
  historyFor: string | null
  /** Image shown enlarged over the page. */
  lightbox: { src: string; alt: string } | null
  toasts: Toast[]
  menu: { x: number; y: number; items: MenuItem[]; alignRight?: boolean } | null
  /** The small calendar for choosing a date, anchored to what was clicked. */
  datePick: ({ x: number; y: number; alignRight?: boolean } & DatePickOptions) | null
  asking: (AskOptions & { resolve: (v: string | null) => void }) | null
}

const DAY = 86400000

export function parseHash(hash: string): Route {
  const [name, ...rest] = hash.replace(/^#\/?/, '').split('/')
  const arg = decodeURIComponent(rest.join('/'))
  switch (name) {
    case 'calendar':
    case 'journal':
    case 'all':
    case 'scratch':
    case 'research':
    case 'trash':
    case 'review':
      return { name }
    case 'tasks':
      return arg ? { name, view: arg } : { name }
    case 'folder':
      return { name, path: arg }
    case 'tag':
      return arg ? { name, tag: arg } : { name: 'home' }
    case 'note':
      return arg ? { name, id: arg } : { name: 'home' }
    default:
      return { name: 'home' }
  }
}

export function routeHash(r: Route): string {
  if (r.name === 'folder') return `#/folder/${r.path.split('/').map(encodeURIComponent).join('/')}`
  if (r.name === 'tag') return `#/tag/${encodeURIComponent(r.tag)}`
  if (r.name === 'note') return `#/note/${r.id}`
  if (r.name === 'tasks' && r.view) return `#/tasks/${encodeURIComponent(r.view)}`
  return `#/${r.name}`
}

function loadSettings(): Settings {
  const saved = local.get<Partial<Settings>>('settings', {})
  // Spell check used to default to off. Turn it on once for settings saved back then; after that the user's choice stands.
  if (!local.get('spellcheckDefaultOn', false)) {
    local.set('spellcheckDefaultOn', true)
    saved.spellcheck = true
    if (Object.keys(saved).length > 1) local.set('settings', saved)
  }
  // The light theme moved to a cooler palette with a blue accent. Anyone still on the old default accent
  // gets the new one once; a colour that was chosen on purpose is left alone.
  if (!local.get('paletteSky', false)) {
    local.set('paletteSky', true)
    if (saved.accent === 'indigo') {
      saved.accent = 'sky'
      local.set('settings', saved)
    }
  }
  // "Things" and "Things Dark" became the default colour themes. A light or dark slot with no theme chosen gets
  // them once; a theme picked on purpose stays, and choosing None afterwards sticks.
  if (!local.get('thingsThemeDefault', false)) {
    local.set('thingsThemeDefault', true)
    if (Object.keys(saved).length) {
      if (!saved.themeLight) saved.themeLight = 'Things'
      if (!saved.themeDark) saved.themeDark = 'Things Dark'
      local.set('settings', saved)
    }
  }
  const settings = { ...DEFAULT_SETTINGS, ...saved }
  // New notes no longer go to the Inbox notebook, which holds the tasks Inbox.
  if ((settings.newNoteFolder as string) === 'inbox') settings.newNoteFolder = 'current'
  return settings
}

/** The sidebar's width until it is dragged. */
export const SIDEBAR_WIDTH = 264

export const useStore = create<State>(() => ({
  loaded: false,
  error: null,
  vault: '',
  local: '',
  trashCount: 0,
  attachmentsFolder: 'attachments',
  remoteContent: false,
  folderTags: {},
  triage: {},
  colorThemes: withBuiltInThemes([]),
  bearInstalled: false,
  notes: {},
  folders: [],
  route: parseHash(location.hash),
  tabs: local.get<string[]>('tabs', []),
  recent: local.get<string[]>('recent', []),
  sidebar: local.get('sidebar', true),
  pane: local.get('pane', true),
  width: local.get('width', 90),
  mode: (['edit', 'source', 'read'] as Mode[]).find((m) => m === local.get<string>('mode', 'edit')) ?? 'edit',
  theme: local.get<Theme>('theme', 'system'),
  dirty: false,
  palette: null,
  capture: false,
  help: false,
  prefs: false,
  themeGallery: '',
  jump: null,
  journalNote: null,
  side: local.get<string | null>('side', null),
  sideTabs: local.get<string[]>('sideTabs', []),
  sideWidth: local.get('sideWidth', 0.5),
  sidebarWidth: local.get('sidebarWidth', SIDEBAR_WIDTH),
  activePane: 'main',
  settings: loadSettings(),
  historyFor: null,
  lightbox: null,
  toasts: [],
  menu: null,
  datePick: null,
  asking: null,
}))

const get = useStore.getState
const set = useStore.setState

// ---------- routing ----------

/**
 * With a tab limit set (Settings → General), the least recently used tabs beyond it are closed, never `keep`, the
 * one being opened. Recency is the order notes were last opened in (`recent`); a tab not in it counts as oldest.
 */
function capTabs(tabs: string[], keep: string, recent: string[]): string[] {
  const max = get().settings.maxTabs
  if (!max || tabs.length <= max) return tabs
  const age = (id: string) => (recent.includes(id) ? recent.indexOf(id) : Infinity)
  const drop = new Set(tabs.filter((id) => id !== keep).sort((a, b) => age(b) - age(a)).slice(0, tabs.length - max))
  return tabs.filter((id) => !drop.has(id))
}

function enterRoute(route: Route) {
  const s = get()
  if (route.name === 'note') {
    const recent = [route.id, ...s.recent.filter((id) => id !== route.id)].slice(0, 60)
    const tabs = !s.settings.tabs ? [route.id] : s.tabs.includes(route.id) ? s.tabs : capTabs([...s.tabs, route.id], route.id, recent)
    local.set('tabs', tabs)
    local.set('recent', recent)
    set({ route, tabs, recent })
  } else {
    set({ route })
  }
}

export function go(route: Route) {
  const hash = routeHash(route)
  if (location.hash === hash) enterRoute(route)
  else location.hash = hash
}

export const openNote = (id: string) => go({ name: 'note', id })

// ---------- side pane ----------

/** Open a note in the side pane (on the right). With `activate` false, the pane you are in stays the active one. */
export function openSide(id: string, activate = true) {
  const s = get()
  const recent = [id, ...s.recent.filter((x) => x !== id)].slice(0, 60)
  const sideTabs = !s.settings.tabs ? [id] : s.sideTabs.includes(id) ? s.sideTabs : capTabs([...s.sideTabs, id], id, recent)
  local.set('side', id)
  local.set('sideTabs', sideTabs)
  local.set('recent', recent)
  set({ side: id, sideTabs, recent, activePane: activate ? 'side' : s.activePane })
}

export function closeSide() {
  local.set('side', null)
  local.set('sideTabs', [])
  set({ side: null, sideTabs: [], activePane: 'main' })
}

/** Close one tab in the side pane; closing the last one closes the pane. */
export function closeSideTab(id: string) {
  const s = get()
  const open = s.sideTabs.filter((t) => s.notes[t])
  const idx = open.indexOf(id)
  const sideTabs = open.filter((t) => t !== id)
  if (!sideTabs.length) return closeSide()
  local.set('sideTabs', sideTabs)
  const side = s.side === id ? sideTabs[Math.min(Math.max(idx, 0), sideTabs.length - 1)] : s.side
  local.set('side', side)
  set({ sideTabs, side })
}

/** Exchange the notes in the two panes. */
export function swapPanes() {
  const s = get()
  const main = s.route.name === 'note' ? s.route.id : null
  if (!s.side || !main) return
  const side = s.side
  openSide(main)
  openNote(side)
}

/** The element that holds a pane: the side note, or the main column (a note, Triage, the Tasks view…). */
const paneBox = (pane: 'main' | 'side') => document.querySelector<HTMLElement>(pane === 'side' ? '.view .side-pane' : '.view > .pane-col')

/**
 * Move the keyboard to the other pane and flash it, so it is plain which one the keys now go to. The caret is where
 * it was left in that pane (CodeMirror keeps its selection); a view without an editor gets the focus itself.
 */
export function switchPane() {
  const s = get()
  if (!s.side || !s.notes[s.side]) {
    toast('There is only one pane. Open a note to the side first (⌘K → Open this note to the side).')
    return
  }
  const to = s.activePane === 'side' ? 'main' : 'side'
  set({ activePane: to })
  const box = paneBox(to)
  if (!box) return
  const editor =
    box.querySelector<HTMLElement>('.journal-day.focused .cm-content') ?? box.querySelector<HTMLElement>('.pane-view .cm-content, .note .cm-content')
  if (editor) editor.focus({ preventScroll: true })
  else {
    // Read mode, Triage, the Tasks view: blur the other pane's editor so their own keys apply here.
    const target = box.querySelector<HTMLElement>('.pane-view > *, .note') ?? box
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    target.focus({ preventScroll: true })
  }
  box.classList.remove('pane-flash')
  void box.offsetWidth // restart the animation when pressed twice quickly
  box.classList.add('pane-flash')
  window.setTimeout(() => box.classList.remove('pane-flash'), 700)
}

export function setSidebarWidth(px: number) {
  const sidebarWidth = Math.round(Math.min(480, Math.max(224, px)))
  local.set('sidebarWidth', sidebarWidth)
  set({ sidebarWidth })
}

export function setSideWidth(fraction: number) {
  const sideWidth = Math.min(0.7, Math.max(0.25, fraction))
  local.set('sideWidth', sideWidth)
  set({ sideWidth })
}

export const setActivePane = (pane: 'main' | 'side') => get().activePane !== pane && set({ activePane: pane })

/** The note that commands act on: the one in the pane you last clicked or typed in. */
export function currentNote(): Note | undefined {
  const s = get()
  if (s.activePane === 'side' && s.side && s.notes[s.side]) return s.notes[s.side]
  if (s.route.name === 'journal') return s.notes[s.journalNote || '']
  return s.route.name === 'note' ? s.notes[s.route.id] : undefined
}

/** Open a note from a click: ⌘-click or ⌥-click opens it in the side pane. */
export function openFromClick(e: { metaKey: boolean; altKey: boolean; ctrlKey: boolean }, id: string) {
  if (e.metaKey || e.altKey || e.ctrlKey) openSide(id)
  else openNote(id)
}

/** Open a note and scroll to where the search text first appears in it. */
export function openNoteAt(id: string, query: string, terms: string[], caret = false) {
  set({ jump: { id, query, terms, caret } })
  openNote(id)
}

/**
 * The same, in the side pane. With `quiet`, the note is only scrolled there (the line lit up briefly): the cursor
 * and the keyboard stay where they are, so a list on the left can show each item's place in the note as you go.
 */
export function openSideAt(id: string, query: string, caret = false, quiet = false) {
  set({ jump: { id, query, terms: [], pane: 'side', caret, quiet } })
  openSide(id, !quiet)
}

window.addEventListener('hashchange', () => enterRoute(parseHash(location.hash)))

// ---------- loading ----------

const same = (a: Note, b: Note) =>
  a.version === b.version &&
  a.content === b.content &&
  a.updated === b.updated &&
  a.path === b.path &&
  a.title === b.title &&
  a.pinned === b.pinned &&
  a.type === b.type &&
  a.expires === b.expires &&
  a.status === b.status &&
  a.source === b.source &&
  a.view === b.view &&
  a.tags.join() === b.tags.join() &&
  JSON.stringify(a.properties ?? {}) === JSON.stringify(b.properties ?? {})

function mergeNotes(list: Note[]): Record<string, Note> {
  const prev = get().notes
  const next: Record<string, Note> = {}
  let changed = list.length !== Object.keys(prev).length
  for (const n of list) {
    const old = prev[n.id]
    if (old && same(old, n)) next[n.id] = old
    else {
      next[n.id] = n
      changed = true
    }
  }
  return changed ? next : prev
}

export async function load() {
  try {
    const data = await api.state()
    const first = !get().loaded
    set({ notes: mergeNotes(data.notes), folders: data.folders, vault: data.vault, local: data.local || '', attachmentsFolder: data.config?.attachments || 'attachments', remoteContent: data.config?.remoteContent === true, folderTags: data.config?.folderTags || {}, triage: data.config?.triage || {}, loaded: true, error: null })
    // Once, at start-up: the colour themes (so the chosen one is applied), and the trash. Before going to the
    // start page, which returns early: when this came after it, the theme was not applied when Margin opened on
    // today's note or the last note.
    if (first) {
      void loadThemes()
      // With the setting on, deleted notes older than it are removed for good.
      const days = get().settings.trashDays
      void (days > 0 ? api.emptyTrash(days).catch(() => {}) : Promise.resolve()).then(() => refreshTrash())
    }
    // Opened without a specific page in the address: go to the start page chosen in settings.
    const { settings, recent, notes } = get()
    if (first && !location.hash.replace(/^#\/?/, '')) {
      const last = recent.find((id) => notes[id])
      if (settings.startPage === 'today') return void openDaily()
      if (settings.startPage === 'last' && last) return openNote(last)
    }
    enterRoute(get().route)
  } catch (e) {
    set({ error: (e as Error).message, loaded: true })
  }
}

/** Count what is in the trash, for the sidebar. */
export async function refreshTrash() {
  try {
    set({ trashCount: (await api.trash()).items.length })
  } catch {
    /* leave the count as it was */
  }
}

/** Put a deleted note back where it came from, and open it. */
export async function restoreFromTrash(file: string, open = true) {
  try {
    const res = await api.restoreTrash(file)
    set({ notes: mergeNotes(res.notes), folders: res.folders })
    void refreshTrash()
    if (res.note) {
      toast(`Restored “${res.note.title}”${res.note.folder ? ` to ${res.note.folder}` : ''}`, open ? undefined : { label: 'Open', run: () => openNote(res.note!.id) })
      if (open) openNote(res.note.id)
    }
    return res.note
  } catch (e) {
    toast(`Could not restore: ${(e as Error).message}`)
    return null
  }
}

/** Pick up edits made to the files outside the app. */
export async function refresh() {
  if (pending.size || !get().loaded) return
  try {
    const data = await api.state()
    if (pending.size) return
    // The folder's settings can be edited by hand while Margin runs: take in the triage note too.
    set({ notes: mergeNotes(data.notes), folders: data.folders, triage: data.config?.triage || {}, error: null })
  } catch {
    /* server unreachable: keep what we have */
  }
}

/** The triage note and its archive, by path, from triage settings: notes whose tasks are not yours. */
export const triagePaths = (cfg: TriageConfig): string[] => [cfg.note, cfg.archive].filter((p): p is string => !!p)

/** The notes whose tasks are not yours (the triage note and its archive), by path: left out of task lists, sinking and archiving. */
export function hiddenTaskNotes(): string[] {
  return triagePaths(get().triage)
}

/** The same, for a component: changes when the triage settings do. */
export function useHiddenTaskNotes(): string[] {
  const note = useStore((s) => s.triage.note)
  const archive = useStore((s) => s.triage.archive)
  return useMemo(() => [note, archive].filter((p): p is string => !!p), [note, archive])
}

/** The triage note, if it is set and exists. */
export function triageNote(): Note | undefined {
  const key = get().triage.note
  return key ? Object.values(get().notes).find((n) => notePathKey(n.path) === notePathKey(key)) : undefined
}

/** The triage archive (where the triage program moves old runs), if it is set and exists. */
export function triageArchiveNote(): Note | undefined {
  const key = get().triage.archive
  return key ? Object.values(get().notes).find((n) => notePathKey(n.path) === notePathKey(key)) : undefined
}

/** Whether a note is the triage note itself (where the Triage view's actions apply). */
export const isTriageNoteId = (id: string | undefined) => !!id && triageNote()?.id === id

/**
 * Whether a note's structure belongs to an outside program (the triage note or its archive): ticking there neither
 * sinks nor repeats, and archiving leaves it alone.
 */
export const isProtectedNote = (id: string | undefined) => !!id && (triageNote()?.id === id || triageArchiveNote()?.id === id)

/** Set which note is the triage note (its path in the notes folder; '' for none). Saved in the folder's settings. */
export async function setTriageNote(path: string) {
  const t = await setTriage({ note: path })
  return t ? (t.note ?? '') : null
}

/** Change the triage settings (each key given replaces the old one). Saved in the notes folder's settings. */
export async function setTriage(patch: Partial<TriageConfig>): Promise<TriageConfig | null> {
  try {
    const res = await api.setConfig({ triage: patch })
    set({ triage: res.config.triage || {} })
    return res.config.triage || {}
  } catch (e) {
    toast((e as Error).message)
    return null
  }
}

/** Add a rule at the end of the triage rules, replacing one for the same category, tag or words. */
export async function addTriageRule(rule: TriageRule) {
  const key = (r: TriageRule) => `${r.category ? 'c' : r.tag ? 't' : 'w'}:${(r.category ?? r.tag ?? r.title ?? '').toLowerCase()}`
  const rules = (get().triage.rules ?? []).filter((r) => key(r) !== key(rule))
  return setTriage({ rules: [...rules, rule] })
}

/**
 * Check the notes on screen, and the triage note, against their files every 10 seconds while the window is
 * visible, and take in any changed outside Margin. A note with unsaved changes is left alone: its save is refused
 * and handled by `conflict`. Returns a function that stops it.
 */
export function watchNotes(): () => void {
  const check = async () => {
    if (document.visibilityState !== 'visible' || !get().loaded) return
    const s = get()
    const ids = new Set<string>([s.route.name === 'note' ? s.route.id : '', s.side ?? '', s.journalNote ?? '', triageNote()?.id ?? ''].filter(Boolean))
    const versions: Record<string, string> = {}
    for (const id of ids) if (s.notes[id]?.version && !pending.has(id)) versions[id] = s.notes[id].version!
    if (!Object.keys(versions).length) return
    try {
      const { changed } = await api.changedNotes(versions)
      const fresh = changed.filter((n) => !pending.has(n.id))
      if (fresh.length) set((st) => ({ notes: { ...st.notes, ...Object.fromEntries(fresh.map((n) => [n.id, n])) } }))
    } catch {
      /* server unreachable: try again next time */
    }
  }
  const timer = window.setInterval(() => void check(), 10_000)
  // Coming back to Margin (from an external editor, say) checks at once, so edits made there show straight away.
  const now = () => void check()
  const onVisible = () => document.visibilityState === 'visible' && now()
  window.addEventListener('focus', now)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    clearInterval(timer)
    window.removeEventListener('focus', now)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

// ---------- saving ----------

interface Pending {
  patch: NotePatch
  timer: number
  inflight: boolean
}
const pending = new Map<string, Pending>()
/** Notes whose last save was refused because the file had changed (see `conflict`). */
const refused = new Set<string>()

/**
 * Save a note's unsaved changes now and wait for them. False when a save was refused (the file had changed) or
 * failed, so whatever depends on the file being as shown should not go ahead.
 */
export async function saveNow(id: string): Promise<boolean> {
  refused.delete(id)
  for (let i = 0; i < 40 && pending.has(id); i++) {
    const p = pending.get(id)!
    if (p.inflight || !Object.keys(p.patch).length) await new Promise((r) => setTimeout(r, 50))
    else await flush(id)
  }
  return !pending.has(id) && !refused.has(id)
}

/** Take in a note as the server has it (after a change made on the server's copy). */
export function takeNote(note: Note) {
  if (!pending.has(note.id)) set((s) => ({ notes: { ...s.notes, [note.id]: note } }))
}

function schedule(id: string, patch: NotePatch, delay: number) {
  const p = pending.get(id) ?? { patch: {}, timer: 0, inflight: false }
  Object.assign(p.patch, patch)
  pending.set(id, p)
  clearTimeout(p.timer)
  p.timer = window.setTimeout(() => flush(id), delay)
  if (!get().dirty) set({ dirty: true })
}

async function flush(id: string) {
  const p = pending.get(id)
  if (!p || p.inflight) return
  clearTimeout(p.timer)
  const patch = p.patch
  p.patch = {}
  p.inflight = true
  try {
    // New content says which version of the file it was made from, so a newer file is never overwritten.
    const res = await api.updateNote(id, patch.content === undefined ? patch : { ...patch, base: get().notes[id]?.version })
    set((s) => {
      const local = s.notes[id]
      if (!local) return s
      const notes = { ...s.notes }
      // Fields edited while the request was in flight stay as they are locally.
      notes[id] = { ...res.note, ...p.patch, content: local.content }
      for (const t of res.touched) if (!pending.has(t.id)) notes[t.id] = t
      return { notes }
    })
  } catch (e) {
    if (isConflict(e)) conflict(id, patch, e.body.note)
    else {
      refused.add(id)
      toast(`Could not save: ${(e as Error).message}`)
    }
  } finally {
    p.inflight = false
    if (Object.keys(p.patch).length) {
      p.timer = window.setTimeout(() => flush(id), 150)
    } else {
      pending.delete(id)
      if (!pending.size) set({ dirty: false })
    }
  }
}

/**
 * A save refused because the file changed on disk (another program, a sync) after the version it was made from:
 * show the note as it is now, and offer to put back what was typed. Nothing is overwritten without asking.
 */
function conflict(id: string, patch: NotePatch, current: Note) {
  refused.add(id)
  const p = pending.get(id)
  // Anything typed while the refused save was on its way was made from the old version too.
  const mine = p?.patch.content ?? patch.content
  if (p) {
    clearTimeout(p.timer)
    p.patch = {}
  }
  set((s) => ({ notes: { ...s.notes, [id]: current } }))
  if (mine === undefined || mine === current.content) return
  toast(
    `“${displayTitle(current)}” was changed outside Margin, so your last change was not saved. It now shows the newer version.`,
    { label: 'Use mine', run: () => updateNote(id, { content: mine }) },
    { sticky: true },
  )
}

function flushAllNow() {
  for (const [id, p] of pending) {
    if (!Object.keys(p.patch).length) continue
    clearTimeout(p.timer)
    api.updateNote(id, p.patch.content === undefined ? p.patch : { ...p.patch, base: get().notes[id]?.version }, true).catch(() => {})
    p.patch = {}
  }
}
window.addEventListener('pagehide', flushAllNow)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') for (const id of pending.keys()) flush(id)
  else refresh()
})
window.addEventListener('focus', () => refresh())

// ---------- ⌘Z for app actions ----------
// A move made from outside the editor (a task to a day or another note) can be undone with ⌘Z, as long as nothing
// has been changed since: any later change to a note (typing, ticking) takes that chance away, and ⌘Z goes back to
// undoing typing as usual. The message's Undo button works the same way.
let pendingUndo: (() => void) | null = null
let undoing = false
let undoneAt = 0
function armUndo(run: () => void) {
  pendingUndo = run
}
/** True while ⌘Z would undo the last move. */
export const canUndoAction = () => !!pendingUndo
/** True just after ⌘Z undid a move, so the menu's copy of the same key press does not undo typing as well. */
export const justUndidAction = () => Date.now() - undoneAt < 600
/** Undo the last move, if it is still undoable. False when there is none. */
export function undoAction(): boolean {
  const run = pendingUndo
  if (!run) return false
  pendingUndo = null
  undoneAt = Date.now()
  undoing = true
  try {
    run()
  } finally {
    undoing = false
  }
  return true
}

export function updateNote(id: string, patch: NotePatch) {
  const note = get().notes[id]
  if (!note) return
  if (!undoing) pendingUndo = null
  // Moved into a notebook: add that notebook's tags. Tags are never taken away on the way out.
  if (patch.folder !== undefined && patch.folder !== note.folder) {
    const tags = withTags(patch.tags ?? note.tags, patch.folder)
    if (tags && tags !== (patch.tags ?? note.tags)) patch = { ...patch, tags }
  }
  const next = { ...note, ...patch }
  if (patch.content !== undefined && patch.content !== note.content) next.updated = new Date().toISOString()
  set((s) => ({ notes: { ...s.notes, [id]: next } }))
  const structural = 'title' in patch || 'folder' in patch
  schedule(id, patch, structural ? 0 : 450)
}

// ---------- notes ----------

function context(): { folder: string } {
  const s = get()
  if (s.settings.newNoteFolder === 'root') return { folder: '' }
  if (s.route.name === 'folder') return { folder: s.route.path }
  if (s.route.name === 'note') {
    const n = s.notes[s.route.id]
    if (n && n.type === 'note') return { folder: n.folder }
  }
  return { folder: '' }
}

/** The tags of a notebook and of every notebook above it. */
export function inheritedTags(folder: string): string[] {
  const { folderTags } = get()
  const parts = folder ? folder.split('/') : []
  return [...new Set(parts.flatMap((_p, i) => folderTags[parts.slice(0, i + 1).join('/')] || []))]
}

const withTags = (tags: string[] | undefined, folder: string) => {
  const extra = inheritedTags(folder).filter((t) => !(tags || []).includes(t))
  return extra.length ? [...(tags || []), ...extra] : tags
}

export async function createNote(fields: Partial<Note>, open = true): Promise<Note | null> {
  try {
    // A note made in a notebook takes that notebook's tags, written into the note itself.
    const tags = withTags(fields.tags, fields.folder || '')
    const { note, folders } = await api.createNote(tags ? { ...fields, tags } : fields)
    set((s) => ({ notes: { ...s.notes, [note.id]: note }, folders }))
    if (open) openNote(note.id)
    return note
  } catch (e) {
    toast(`Could not create note: ${(e as Error).message}`)
    return null
  }
}

const ARTICLE_TEMPLATE = `## Summary\n\n\n## Quotes\n\n> \n\n## My notes\n\n`

export async function newNote(kind: NoteType | 'canvas' = 'note', fields: Partial<Note> = {}) {
  if (kind === 'scratch') {
    const stamp = new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    return createNote({
      title: `Scratch — ${stamp.replace(/[:/]/g, '.')}`,
      folder: get().settings.scratchFolder,
      type: 'scratch',
      expires: new Date(Date.now() + get().settings.scratchDays * DAY).toISOString(),
      ...fields,
    })
  }
  if (kind === 'article') {
    const url = await ask({
      title: 'New research note',
      message: 'Paste a link to start from, or leave it empty.',
      placeholder: 'https://…',
      confirmLabel: 'Create',
    })
    if (url === null) return null
    let title = 'Untitled article'
    let summary = ''
    const source = /^https?:\/\//i.test(url.trim()) ? url.trim() : ''
    if (source) {
      const meta = await api.unfurl(source).catch(() => ({ title: '', description: '' }))
      title = meta.title || new URL(source).hostname
      summary = meta.description
    } else if (url.trim()) title = url.trim()
    return createNote({
      title,
      folder: 'Research',
      type: 'article',
      status: 'unread',
      source: source || undefined,
      content: summary ? ARTICLE_TEMPLATE.replace('## Summary\n\n', `## Summary\n\n${summary}\n`) : ARTICLE_TEMPLATE,
      ...fields,
    })
  }
  if (kind === 'canvas') return createNote({ title: 'Untitled canvas', view: 'canvas', ...context(), ...fields })
  return createNote({ title: 'Untitled', ...context(), ...fields })
}

export function findDaily(date: string): Note | undefined {
  return Object.values(get().notes).find((n) => n.type === 'daily' && n.title === date)
}

/** What a new daily note starts with until the "Daily" template note is edited. */
export const DAILY_TEMPLATE = `## Top 3 for {{day}}

- [ ] 

## Log

- 
`

const makingDaily = new Map<string, Promise<Note | null>>()
/** The daily note for a date, created from the template if it does not exist yet. */
export function ensureDaily(date: string): Promise<Note | null> {
  const existing = findDaily(date)
  if (existing) {
    // Made ahead of time (a task moved to the day): it still takes in the last day's unfinished Top 3, once.
    if (date === today() && get().settings.carryTop3 !== false && local.get('carriedOn', '') !== date) {
      local.set('carriedOn', date)
      if (existing.created.slice(0, 10) < date) carryTop3(existing.id)
    }
    return Promise.resolve(existing)
  }
  // Two requests for the same new day (or for the template) must not create it twice.
  let making = makingDaily.get(date)
  if (!making) {
    making = createDaily(date)
      .then((note) => {
        // A new day starts with whatever was left unticked in the last day's Top 3.
        if (note && date === today() && get().settings.carryTop3 !== false) (local.set('carriedOn', date), carryTop3(note.id))
        return note
      })
      .finally(() => makingDaily.delete(date))
    makingDaily.set(date, making)
  }
  return making
}

/**
 * Move the unfinished Top 3 items of the most recent earlier daily note into this one.
 * Called when today's note is created, and by the command of the same name.
 */
export function carryTop3(targetId?: string, announce = false) {
  const target = targetId ? get().notes[targetId] : findDaily(today())
  if (!target) return void (announce && toast("Open today's note first"))
  const earlier = Object.values(get().notes)
    .filter((n) => n.type === 'daily' && isYmd(n.title) && n.title < target.title)
    .sort((a, b) => b.title.localeCompare(a.title))[0]
  const taken = earlier ? takeUnfinishedTop3(earlier.content) : { items: [], rest: '' }
  if (!earlier || !taken.items.length) return void (announce && toast('Nothing unfinished in the last Top 3'))
  const before = { from: earlier.content, to: target.content }
  updateNote(earlier.id, { content: taken.rest })
  updateNote(target.id, { content: addToTop3(target.content, taken.items) })
  const n = taken.items.length
  toast(`Moved ${n} unfinished Top 3 item${n === 1 ? '' : 's'} from ${dailyLabel(earlier.title)}`, {
    label: 'Undo',
    run: () => {
      updateNote(earlier.id, { content: before.from })
      updateNote(target.id, { content: before.to })
    },
  })
}

let makingTemplate: Promise<Note | null> | null = null
async function createDaily(date: string): Promise<Note | null> {
  const { dailyFolder, dailyView, dailyTemplate } = get().settings
  // A note called "Daily" in the templates notebook is the template. Text typed into Settings before that note
  // existed still counts. With neither, the note is made from the built-in template, so the template lives in the
  // notes folder and comes along to another computer.
  let template = templates().find((n) => /^daily( notes?)?$/i.test(n.title.trim())) ?? null
  if (!template && !dailyTemplate.trim()) {
    makingTemplate ??= createNote({ title: 'Daily', folder: get().settings.templatesFolder, content: DAILY_TEMPLATE }, false).finally(() => (makingTemplate = null))
    template = await makingTemplate
  }
  // Someone else may have made the day's note while the template was being created.
  const again = findDaily(date)
  if (again) return again
  // Placeholders are filled for the day the note is for, which is not always today.
  const when = parseYmd(date)
  const now = new Date()
  when.setHours(now.getHours(), now.getMinutes())
  const content = fillTemplate(template ? template.content : dailyTemplate, date, when)
  return createNote({ title: date, folder: dailyFolder, type: 'daily', view: dailyView === 'canvas' ? 'canvas' : '', content, ...(template?.tags.length ? { tags: template.tags } : {}) }, false)
}

export async function openDaily(date = today()) {
  if (!isYmd(date)) return
  const note = await ensureDaily(date)
  if (note) openNote(note.id)
}

export async function deleteNote(id: string) {
  const note = get().notes[id]
  if (!note) return
  const p = pending.get(id)
  if (p) {
    clearTimeout(p.timer)
    pending.delete(id)
    if (!pending.size) set({ dirty: false })
  }
  let trashed: string | null = null
  try {
    trashed = (await api.deleteNote(id)).trashed
  } catch (e) {
    return toast(`Could not delete: ${(e as Error).message}`)
  }
  void refreshTrash()
  set((s) => {
    const notes = { ...s.notes }
    delete notes[id]
    return { notes }
  })
  if (get().sideTabs.includes(id) || get().side === id) closeSideTab(id)
  closeTab(id)
  // Undo takes the very file back out of the trash, so the note keeps its id and version history.
  toast(`Moved “${note.title}” to trash`, {
    label: 'Undo',
    run: () => (trashed ? void restoreFromTrash(trashed) : void createNote(note, false)),
  })
}

export function closeTab(id: string) {
  const s = get()
  const idx = s.tabs.indexOf(id)
  if (idx < 0) return
  const tabs = s.tabs.filter((t) => t !== id)
  local.set('tabs', tabs)
  set({ tabs })
  if (s.route.name === 'note' && s.route.id === id) {
    const next = tabs[Math.min(idx, tabs.length - 1)]
    go(next ? { name: 'note', id: next } : { name: 'home' })
  }
}

/** The tabs of the pane the keyboard is in, and how to open one of them there. */
export function paneTabs(): { tabs: string[]; current: string; open: (id: string) => void } {
  const s = get()
  if (s.activePane === 'side' && s.side) return { tabs: s.sideTabs.filter((id) => s.notes[id]), current: s.side, open: openSide }
  return { tabs: s.tabs.filter((id) => s.notes[id]), current: s.route.name === 'note' ? s.route.id : '', open: openNote }
}

export function cycleTab(dir: 1 | -1) {
  const { tabs, current, open } = paneTabs()
  if (!tabs.length) return
  open(tabs[(tabs.indexOf(current) + dir + tabs.length) % tabs.length])
}

/** Close every tab in the active pane except the note it is showing. */
export function closeOtherTabs() {
  const s = get()
  if (s.activePane === 'side' && s.side) {
    local.set('sideTabs', [s.side])
    return set({ sideTabs: [s.side] })
  }
  const keep = s.route.name === 'note' ? [s.route.id] : []
  local.set('tabs', keep)
  set({ tabs: keep })
}

/** Close every tab in the active pane. */
export function closeAllTabs() {
  const s = get()
  if (s.activePane === 'side' && s.side) return closeSide()
  local.set('tabs', [])
  set({ tabs: [] })
  if (s.route.name === 'note') go({ name: 'home' })
}

export async function renameNote(id: string) {
  const note = get().notes[id]
  if (!note) return
  const title = await ask({ title: 'Rename note', message: 'Links to this note in other notes are updated to match.', initial: note.title, confirmLabel: 'Rename' })
  if (title?.trim() && title.trim() !== note.title) updateNote(id, { title: title.trim() })
}

/** Open the tag picker for a note: existing tags complete as you type, or a new one is created. */
export function addTag(id: string) {
  if (get().notes[id]) ui({ palette: { mode: 'tag', noteId: id } })
}

/** Add tags to one note. Typed text may hold several, separated by spaces or commas. */
export function applyTags(id: string, text: string) {
  const note = get().notes[id]
  if (!note) return
  const tags = [...new Set(text.split(/[\s,]+/).map((t) => t.replace(/^#/, '')).filter(Boolean))]
  const fresh = tags.filter((t) => !note.tags.includes(t))
  if (!tags.length) return
  if (!fresh.length) return toast('This note already has that tag')
  updateNote(id, { tags: [...note.tags, ...fresh] })
  toast(`Added ${fresh.map((t) => '#' + t).join(' ')}`)
}

export async function duplicateNote(id: string) {
  const n = get().notes[id]
  if (!n) return
  const { id: _id, path: _path, created: _c, updated: _u, ...rest } = n
  await createNote({ ...rest, title: `${n.title} copy`, pinned: false })
}

/** The time in the format chosen in settings: 16:54 or 4:54 PM. */
export const timeNow = (d = new Date()) => formatDate(d, get().settings.timeFormat === '12' ? 'h:mm A' : 'HH:mm')

/** Add an entry to today's daily note: a card if the day is a canvas, otherwise a line on the page. */
async function addToDaily(body: string, withTime: boolean): Promise<Note | null> {
  const note = await ensureDaily(today())
  if (!note) return null
  const current = get().notes[note.id] ?? note
  let content: string
  if (current.view === 'canvas') content = appendCard(current.content, body)
  else {
    const [head, ...rest] = body.split('\n')
    // Something typed as a task ("- [ ] call Sam") goes in as that task, not as a timestamped line.
    const first = /^\s*[-*+]\s+\[[ xX-]\]\s+\S/.test(head) ? head.trim() : `- ${withTime ? `**${timeNow()}** : ` : ''}${head}`
    const entry = [first, ...rest.map((l) => '  ' + l)].join('\n')
    const idx = current.content.indexOf('\n\n<!-- canvas -->')
    const page = idx < 0 ? current.content : current.content.slice(0, idx)
    const tail = idx < 0 ? '' : current.content.slice(idx)
    // An empty bullet left at the end by the template is where the first entry goes.
    const kept = page.replace(/\n+$/, '').replace(/(^|\n)[-*+][ \t]*$/, '$1').replace(/\n+$/, (m) => (m.length > 1 ? '\n\n' : '\n'))
    content = (kept.trim() ? kept + (kept.endsWith('\n') ? '' : '\n') : '') + entry + tail
  }
  updateNote(note.id, { content })
  return note
}

// ---------- templates and meeting notes ----------

export const MEETING_TEMPLATE = `- **When:** {{date:ddd, Do MMM}}, {{time:h:mmA}}
- **Who:** 

## Notes

- 

## Decisions

- 

## Action items

- [ ] 
`

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/**
 * Format a date with the same tokens Obsidian uses: YYYY YY, MMMM MMM MM M, Do DD D, dddd ddd,
 * HH H (24-hour), hh h (12-hour), mm, A a. Text in [brackets] is kept as written.
 */
export function formatDate(d: Date, pattern: string): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = d.getDate()
  const ordinal = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'
  const h12 = d.getHours() % 12 || 12
  const tokens: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    YY: String(d.getFullYear()).slice(-2),
    MMMM: MONTHS[d.getMonth()],
    MMM: MONTHS[d.getMonth()].slice(0, 3),
    MM: pad(d.getMonth() + 1),
    M: String(d.getMonth() + 1),
    Do: day + ordinal,
    DD: pad(day),
    D: String(day),
    dddd: DAYS[d.getDay()],
    ddd: DAYS[d.getDay()].slice(0, 3),
    HH: pad(d.getHours()),
    H: String(d.getHours()),
    hh: pad(h12),
    h: String(h12),
    mm: pad(d.getMinutes()),
    A: d.getHours() < 12 ? 'AM' : 'PM',
    a: d.getHours() < 12 ? 'am' : 'pm',
  }
  return pattern.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|HH|H|hh|h|mm|A|a/g, (token, literal) => (literal !== undefined ? literal : tokens[token]))
}

/** Fill in {{date}}, {{time}}, {{day}} and {{title}}. {{date:FORMAT}} and {{time:FORMAT}} take a pattern, see formatDate. */
export function fillTemplate(text: string, title: string, now = new Date()): string {
  return text.replace(/\{\{\s*(date|time|day|title)\s*(?::([^}]*))?\}\}/gi, (_m, key: string, pattern?: string) => {
    const k = key.toLowerCase()
    if (k === 'title') return title
    if (pattern?.trim()) return formatDate(now, pattern.trim())
    return k === 'date' ? ymd(now) : k === 'time' ? timeNow(now) : DAYS[now.getDay()]
  })
}

/** Templates are ordinary notes kept in the templates notebook. */
export function templates(): Note[] {
  const folder = get().settings.templatesFolder
  return Object.values(get().notes)
    .filter((n) => n.folder === folder)
    .sort((a, b) => a.title.localeCompare(b.title))
}

export async function newFromTemplate(templateId: string) {
  const template = get().notes[templateId]
  if (!template) return null
  const folder = context().folder === get().settings.templatesFolder ? '' : context().folder
  return createNote({ title: `Untitled ${template.title.toLowerCase()}`, folder, tags: template.tags, content: fillTemplate(template.content, template.title) })
}

/** The meeting template note, created from the built-in one the first time it is needed. */
export async function meetingTemplate(): Promise<Note | null> {
  const existing = templates().find((n) => n.title.toLowerCase() === 'meeting notes')
  return existing ?? createNote({ title: 'Meeting notes', folder: get().settings.templatesFolder, tags: ['meeting'], content: MEETING_TEMPLATE }, false)
}

export async function newTemplate() {
  return createNote({ title: 'Untitled template', folder: get().settings.templatesFolder })
}

export async function newMeeting() {
  const name = await ask({ title: 'New meeting note', message: 'What is the meeting? Leave empty to name it later.', placeholder: 'Atlas weekly sync', confirmLabel: 'Create' })
  if (name === null) return null
  const { meetingsFolder, meetingsSubfolder, meetingLink } = get().settings
  const template = await meetingTemplate()
  const title = name.trim() || 'Meeting'
  // Filed by date, e.g. Meetings/2026/Oct, so the notebook stays tidy without any sorting by hand.
  const folder = [meetingsFolder, meetingsSubfolder.trim() && formatDate(new Date(), meetingsSubfolder.trim())].filter(Boolean).join('/')
  const note = await createNote({ title, folder, tags: template?.tags.length ? template.tags : ['meeting'], content: fillTemplate(template?.content ?? MEETING_TEMPLATE, title) }, false)
  if (!note) return null
  if (meetingLink) await addToDaily(`[[${note.title}]]`, true)
  openNote(note.id)
  return note
}

export const PERSON_TEMPLATE = `## Next time

- 

## Meetings

### {{date:ddd, Do MMM YYYY}}

- 

**Actions**

- [ ] 

## About

- **Role:** 
- **Team:** 
`

/** The person template note, created from the built-in one the first time it is needed. */
export async function personTemplate(): Promise<Note | null> {
  const existing = templates().find((n) => n.title.toLowerCase() === 'person')
  return existing ?? createNote({ title: 'Person', folder: get().settings.templatesFolder, tags: ['person'], content: PERSON_TEMPLATE }, false)
}

/** A running note for one person: things to raise next time, then one dated entry per meeting. */
export async function newPerson() {
  const name = await ask({ title: 'New person note', message: 'Who is it for? One note holds every 1:1 with them.', placeholder: 'Priya Sharma', confirmLabel: 'Create' })
  if (!name?.trim()) return null
  const existing = Object.values(get().notes).find((n) => n.title.toLowerCase() === name.trim().toLowerCase())
  if (existing) {
    openNote(existing.id)
    toast('That note already exists, so it was opened instead')
    return existing
  }
  const template = await personTemplate()
  return createNote({ title: name.trim(), folder: get().settings.peopleFolder, tags: template?.tags.length ? template.tags : ['person'], content: fillTemplate(template?.content ?? PERSON_TEMPLATE, name.trim()) })
}

/** Lines of the page (not the canvas) and the index where the section under `heading` ends. -1 if there is no such heading. */
function sectionEnd(lines: string[], heading: string): { at: number; start: number } {
  const want = heading.trim().toLowerCase()
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s+/, '').replace(/\s*#*\s*$/, '').toLowerCase() === want)
  if (start < 0) return { at: -1, start }
  const level = /^#+/.exec(lines[start])![0].length
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const h = /^(#{1,6})\s/.exec(lines[i])
    if (h && h[1].length <= level) {
      end = i
      break
    }
  }
  while (end > start + 1 && !lines[end - 1].trim()) end--
  return { at: end, start }
}

/** Start today's entry in a person note: a dated heading at the top of "Meetings", newest first. */
export function addMeetingEntry(id: string) {
  const note = get().notes[id]
  if (!note) return
  const idx = note.content.indexOf('\n\n<!-- canvas -->')
  const page = idx < 0 ? note.content : note.content.slice(0, idx)
  const tail = idx < 0 ? '' : note.content.slice(idx)
  const lines = page.split('\n')
  const title = formatDate(new Date(), 'ddd, Do MMM YYYY')
  if (lines.some((l) => l.trim() === `### ${title}`)) return toast('Today already has an entry in this note')
  const entry = [`### ${title}`, '', '- ', '', '**Actions**', '', '- [ ] ', '']
  const { start } = sectionEnd(lines, 'Meetings')
  if (start < 0) lines.push(...(lines[lines.length - 1]?.trim() ? [''] : []), '## Meetings', '', ...entry)
  else lines.splice(start + 1, 0, '', ...entry.slice(0, -1))
  updateNote(id, { content: lines.join('\n') + tail })
  set({ jump: { id, query: `### ${title}`, terms: [], caret: true } })
}

/**
 * The Inbox notebook as it is spelled in the notes folder: the setting names it, but a notebook that differs
 * only in capitals or spaces ("inbox") is the same one, and new notes go into it rather than beside it.
 */
export function inboxNotebook(): string {
  const wanted = get().settings.inboxFolder.split('/').map((s) => s.trim()).filter(Boolean).join('/')
  return get().folders.find((f) => f.toLowerCase() === wanted.toLowerCase()) ?? wanted
}

/** The Inbox note (the note called Inbox in the Inbox notebook), if there is one. */
export function inboxNote(): Note | undefined {
  const s = get()
  return Object.values(s.notes).find((n) => n.type !== 'scratch' && isInboxNote(n, s.settings.inboxFolder))
}

/** The Inbox note, made empty in the Inbox notebook the first time it is needed. */
export async function ensureInboxNote(): Promise<Note | null> {
  return inboxNote() ?? (await createNote({ title: INBOX_NOTE_TITLE, folder: inboxNotebook(), content: '' }, false))
}

/**
 * Save one task from the task capture box to the Inbox note. `raw` is the task as typed, after the checkbox;
 * dates typed in words should already be resolved. A task with a day goes on to Today or Upcoming from there.
 */
export async function captureTask(raw: string, notes = '') {
  const task = raw.trim().replace(/\s+/g, ' ')
  if (!task) return
  const note = await ensureInboxNote()
  if (!note) return
  // Notes go on the lines under the task, indented, so they belong to it. Blank lines are left out: a blank
  // line would end the task's block, and Move to note would then leave the notes behind.
  const under = notes.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).map((l) => '  ' + l)
  appendToNote(get().notes[note.id] ?? note, [`- [ ] ${task}`, ...under].join('\n'), '', true)
  toast(`Task added to the Inbox`, { label: 'Open', run: () => openNote(note.id) })
}

/** Put lines into a note's page in front of line `at` (from 0; past the end means at the end), each indented by `indent`. */
function insertIntoNote(note: Note, text: string, at: number, indent: string) {
  const idx = note.content.indexOf('\n\n<!-- canvas -->')
  const page = idx < 0 ? note.content : note.content.slice(0, idx)
  const tail = idx < 0 ? '' : note.content.slice(idx)
  const lines = page.split('\n')
  // A page ending in a line break has an empty last "line"; what is dropped at the end goes before it.
  const end = lines.length && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
  lines.splice(Math.max(0, Math.min(at, end)), 0, ...text.split('\n').map((l) => indent + l))
  updateNote(note.id, { content: lines.join('\n') + tail })
}

/**
 * Add text as a list item to a note, under `heading` or at the end of the page. With `asIs`, the lines go in
 * exactly as given. Where it went: the line, or -1 for the end. Null when there was nothing to add.
 */
function appendToNote(note: Note, text: string, heading: string, asIs = false, createHeading = false, headingAtTop = false): number | null {
  const id = note.id
  const body = asIs ? text.replace(/\n+$/, '') : text.trim()
  if (!body.trim()) return null
  const [head, ...rest] = body.split('\n')
  // Already a list item or a task: keep it as typed.
  const entry = asIs ? body.split('\n') : [/^\s*([-*+]|\d+[.)])\s/.test(head) ? head : `- ${head}`, ...rest.map((l) => '  ' + l)]
  const idx = note.content.indexOf('\n\n<!-- canvas -->')
  const page = idx < 0 ? note.content : note.content.slice(0, idx)
  const tail = idx < 0 ? '' : note.content.slice(idx)
  const kept = page.replace(/\n+$/, '')
  // An empty note gets the entry as its first line, not after a blank one.
  const lines = kept ? kept.split('\n') : []
  const { at, start } = heading ? sectionEnd(lines, heading) : { at: -1, start: -1 }
  if (at < 0 && heading && createHeading && headingAtTop) {
    // The heading is not there yet and belongs at the top (Planned in a daily note): above everything else.
    lines.unshift(`## ${heading}`, '', ...entry, ...(lines.length ? [''] : []))
  } else if (at < 0 && heading && createHeading) {
    // The heading is not there yet: add it at the end of the page, with the entry under it.
    lines.push(...(lines.length && lines[lines.length - 1].trim() ? [''] : []), `## ${heading}`, '', ...entry)
  } else if (at < 0) lines.push(...entry)
  else if (at === start + 1) {
    // Right under the heading: leave a blank line between them, as notes are written.
    lines.splice(at, 0, '', ...entry)
  } else {
    // An empty "- " left by a template is where the first entry goes.
    if (/^\s*[-*+]\s*$/.test(lines[at - 1] ?? '')) lines.splice(at - 1, 1, ...entry)
    else lines.splice(at, 0, ...entry)
  }
  updateNote(id, { content: (lines.join('\n').trim() ? lines.join('\n') + '\n' : '') + tail })
  return at
}

// ---------- tasks ----------

/** Save the current list of the Tasks view under a name, and open it. */
export async function saveTaskView(view: TaskView) {
  const name = await ask({ title: 'Save this filter', message: 'It will appear under Tasks in the sidebar.', placeholder: 'Atlas this week', confirmLabel: 'Save' })
  if (!name?.trim()) return
  const saved: SavedTaskView = { ...view, id: Math.random().toString(36).slice(2, 8), name: name.trim() }
  setSetting('taskViews', [...get().settings.taskViews, saved])
  go({ name: 'tasks', view: `s:${saved.id}` })
}

export function updateTaskView(id: string, patch: Partial<SavedTaskView>) {
  setSetting('taskViews', get().settings.taskViews.map((v) => (v.id === id ? { ...v, ...patch } : v)))
}

export async function renameTaskView(id: string) {
  const view = get().settings.taskViews.find((v) => v.id === id)
  if (!view) return
  const name = await ask({ title: 'Rename filter', initial: view.name, confirmLabel: 'Rename' })
  if (name?.trim()) updateTaskView(id, { name: name.trim() })
}

export function deleteTaskView(id: string) {
  const view = get().settings.taskViews.find((v) => v.id === id)
  if (!view) return
  setSetting('taskViews', get().settings.taskViews.filter((v) => v.id !== id))
  const route = get().route
  if (route.name === 'tasks' && route.view === `s:${id}`) go({ name: 'tasks' })
  toast(`Removed the filter “${view.name}”`, { label: 'Undo', run: () => setSetting('taskViews', [...get().settings.taskViews, view]) })
}

/** The heading in a note that tasks moved into it with M go under, made when it is not there. */
export const OPEN_THREADS = 'Open Threads'

/** Move a task into another note, under its Open Threads heading, as Things moves a to-do into a project. */
export const moveTaskToNote = (task: Task, targetId: string) => moveTasksToNote([task], targetId, OPEN_THREADS)

/**
 * Where a new project note goes when it is made from the Move to note picker: a "Notebook/Title" typed in full
 * goes there; otherwise the notebook of the project note edited most recently (Work, usually), or the top level.
 */
export function newProjectPlace(typed: string): { folder: string; title: string } {
  const parts = typed.split('/').map((s) => s.trim()).filter(Boolean)
  if (parts.length > 1) return { folder: parts.slice(0, -1).join('/'), title: parts[parts.length - 1] }
  const s = get()
  const recent = Object.values(s.notes)
    .filter((n) => isProjectNote(n, s.settings))
    .sort((a, b) => b.updated.localeCompare(a.updated))[0]
  return { folder: recent?.folder ?? '', title: parts[0] ?? typed.trim() }
}

/** Make a new note, with its Open Threads heading, and move a task under it. */
export async function moveTaskToNewNote(task: Task, typed: string) {
  const { folder, title } = newProjectPlace(typed)
  if (!title) return
  const note = await createNote({ title, folder, content: `## ${OPEN_THREADS}\n` }, false)
  if (note) moveTasksToNote([task], note.id, OPEN_THREADS)
}

/** The heading at the top of a daily note that tasks moved to that day go under, made when it is not there. */
export const PLANNED = 'Planned'

/**
 * Move tasks to a day: into that day's daily note (made if needed), under Planned at the top, planned for the day.
 * A task keeps its project: its line gets a link to the project note (or the note it came from), which is how a
 * task in a daily note is counted under a project. Triage tasks are not moved this way (M or F moves them first).
 */
export async function moveTasksToDay(tasks: Task[], date: string) {
  const own = tasks.filter((t) => !isProtectedNote(t.noteId))
  if (!own.length) return toast('Triage suggestions move with M or F first; then they can go to a day.')
  const day = await ensureDaily(date)
  if (!day) return toast('Could not make the daily note for that day.')
  const s = get()
  // Already in that day's note: only the planned day changes.
  const here = own.filter((t) => t.noteId === day.id)
  for (const t of here) updateTask(t, { raw: withDetails(t.raw, { scheduled: date }) })
  const rest = own.filter((t) => t.noteId !== day.id)
  if (!rest.length) return here.length ? toast(`Planned for ${shortDate(date)}`) : undefined
  const rewrite = dayRewrite(date)
  const label = `${rest.length === 1 ? 'Moved' : `Moved ${rest.length} tasks`} to ${dailyLabel(date)} › ${PLANNED}`
  moveTasksToNote(rest, day.id, PLANNED, { top: true, rewrite, done: label })
}

/**
 * Move tasks into a note, wherever they are dropped: into a daily note as a move to that day (planned for it, with a
 * link to the project), into any other note under Open Threads, as M does. With `at` (a line of the note's page,
 * from 0), they go in at that line instead, indented with `indent` (the list they land in).
 */
export async function moveTasksTo(tasks: Task[], targetId: string, place: { at?: number; indent?: string } = {}) {
  const target = get().notes[targetId]
  if (!target) return
  if (target.type === 'daily' && isYmd(target.title)) {
    if (place.at === undefined) return moveTasksToDay(tasks, target.title)
    const date = target.title
    return moveTasksToNote(tasks.filter((t) => !isProtectedNote(t.noteId)), targetId, '', { at: place.at, indent: place.indent, rewrite: dayRewrite(date), done: `Moved to ${dailyLabel(date)}` })
  }
  moveTasksToNote(tasks.filter((t) => !isProtectedNote(t.noteId)), targetId, place.at === undefined ? OPEN_THREADS : '', place)
}

/** A task's text on its way to a day: planned for it, with a link to its project unless it comes from a daily note. */
function dayRewrite(date: string) {
  const s = get()
  return (t: Task) => {
    let raw = withDetails(t.raw, { scheduled: date })
    const from = s.notes[t.noteId]
    if (from && from.type !== 'daily') {
      for (const id of projectsOf(t, s.notes, s.settings)) {
        const title = s.notes[id]?.title
        if (title && s.notes[id].type !== 'daily' && !raw.includes(`[[${title}`)) raw += ` [[${title}]]`
      }
    }
    return raw
  }
}

/**
 * Move tasks into another note: each task's line, and the indented lines under it (notes, sub-tasks), are taken
 * out of its note and added, in order, at the end of the other one's page. One Undo puts everything back.
 */
export function moveTasksToNote(tasks: Task[], targetId: string, heading = '', opts: { top?: boolean; rewrite?: (t: Task) => string; done?: string; at?: number; indent?: string } = {}) {
  const s = get()
  const target = s.notes[targetId]
  if (!target) return
  const before: Record<string, string> = {}
  const blocks: string[] = []
  let moved = 0
  const bySource = new Map<string, Task[]>()
  for (const t of tasks) if (t.noteId !== targetId) bySource.set(t.noteId, [...(bySource.get(t.noteId) ?? []), t])
  for (const [id, list] of bySource) {
    const source = get().notes[id]
    if (!source) continue
    const lines = source.content.split('\n')
    // The block of each task: its line and the lines indented under it. A task inside another's block goes with it.
    const ranges: [number, number][] = []
    for (const t of [...list].sort((a, b) => a.line - b.line)) {
      if (ranges.some(([a, b]) => t.line >= a && t.line < b)) continue
      const m = TASK_LINE.exec(lines[t.line] ?? '')
      if (!m || m[4] !== t.raw) continue
      const indent = /^\s*/.exec(lines[t.line])![0].length
      let end = t.line + 1
      while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])![0].length > indent) end++
      ranges.push([t.line, end])
      // Written at the left edge in the new note; the lines under it keep their indent relative to it.
      const block = lines.slice(t.line, end).map((l) => l.slice(Math.min(indent, /^\s*/.exec(l)![0].length)))
      // The task's own text can be changed on the way (a planned day and a link back, for a move to a day).
      if (opts.rewrite) block[0] = block[0].slice(0, block[0].length - m[4].length) + opts.rewrite(t)
      blocks.push(block.join('\n'))
      moved++
    }
    if (!ranges.length) continue
    before[id] = source.content
    for (const [a, b] of [...ranges].reverse()) lines.splice(a, b - a)
    // A daily note's Planned heading left with nothing under it goes too (Undo brings it back with the rest).
    if (source.type === 'daily') {
      const h = lines.findIndex((l) => l.trim() === `## ${PLANNED}`)
      if (h >= 0) {
        let end = h + 1
        while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++
        if (lines.slice(h + 1, end).every((l) => !l.trim())) lines.splice(h, end - h)
      }
    }
    updateNote(id, { content: lines.join('\n') })
  }
  if (!moved) return toast('Those tasks have changed since this list was drawn. Try again.')
  before[target.id] = target.content
  if (opts.at !== undefined) insertIntoNote(get().notes[target.id] ?? target, blocks.join('\n'), opts.at, opts.indent ?? '')
  else appendToNote(get().notes[target.id] ?? target, blocks.join('\n'), heading, true, !!heading, !!opts.top)
  const after = Object.fromEntries(Object.keys(before).map((id) => [id, get().notes[id]?.content]))
  const undo = () => {
    // Only put things back if none of the notes has been changed since.
    const now = get().notes
    if (Object.keys(before).some((id) => now[id]?.content !== after[id])) return toast('Those notes have changed since; nothing was undone.')
    undoing = true
    try {
      for (const [id, content] of Object.entries(before)) updateNote(id, { content })
    } finally {
      undoing = false
    }
    toast(`Undid the move${moved === 1 ? '' : ` of ${moved} tasks`}`)
  }
  toast(opts.done ?? `Moved ${moved === 1 ? 'to' : `${moved} tasks to`} ${displayTitle(target)}${heading ? ` › ${heading}` : ''}`, {
    label: 'Undo',
    run: () => (pendingUndo === undo ? undoAction() : undo()),
  })
  armUndo(undo)
}

/** What a drag of a list item or a section carries: its note, the line it starts on (0-based) and that line's text. */
export interface BlockRef {
  noteId: string
  line: number
  text: string
  kind: 'list' | 'section'
}

/**
 * The lines a dragged list item or section covers in a note's lines, as [first, end) (end not included), or null
 * when the line is no longer what was picked up. A list item takes the lines indented under it; a section runs to
 * the next heading of its level or higher.
 */
export function blockRange(lines: string[], ref: BlockRef): [number, number] | null {
  if (lines[ref.line] !== ref.text) return null
  if (ref.kind === 'section') {
    const s = sections(lines.join('\n')).find((x) => x.start === ref.line)
    return s ? [s.start, s.end] : null
  }
  const indent = /^\s*/.exec(lines[ref.line])![0].length
  let end = ref.line + 1
  while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])![0].length > indent) end++
  return [ref.line, end]
}

/**
 * Move a list item (with the lines under it) or a section (a heading and everything under it) into another note:
 * at a line when dropped into its text (`at`, with a list item re-indented to `indent`), or else a list item under
 * Open Threads (at the end of a daily note) and a section at the end. One Undo (and ⌘Z straight after) puts both
 * notes back.
 */
export function moveBlockTo(ref: BlockRef, targetId: string, place: { at?: number; indent?: string } = {}) {
  const source = get().notes[ref.noteId]
  const target = get().notes[targetId]
  if (!source || !target || source.id === target.id || isProtectedNote(source.id) || isProtectedNote(target.id)) return
  // The page only: a canvas kept below it is not part of any section.
  const cut = source.content.indexOf('\n\n<!-- canvas -->')
  const canvasTail = cut < 0 ? '' : source.content.slice(cut)
  const lines = (cut < 0 ? source.content : source.content.slice(0, cut)).split('\n')
  const range = blockRange(lines, ref)
  if (!range) return toast('That has changed since it was picked up. Try again.')
  const [a, b] = range
  const own = /^\s*/.exec(lines[a])![0].length
  let block = lines.slice(a, b).map((l) => l.slice(Math.min(own, /^\s*/.exec(l)![0].length)))
  if (ref.kind === 'section') block = trimLines(block)
  const before: Record<string, string> = { [source.id]: source.content, [target.id]: target.content }
  // Out of the source; a section takes the blank lines it leaves behind with it.
  const rest = [...lines.slice(0, a), ...lines.slice(b)]
  if (ref.kind === 'section') while (a > 0 && a < rest.length && !rest[a - 1].trim() && !rest[a].trim()) rest.splice(a, 1)
  updateNote(source.id, { content: rest.join('\n') + canvasTail })
  const into = get().notes[target.id] ?? target
  if (place.at !== undefined) {
    if (ref.kind === 'section') {
      // Set off from what is around it by a blank line, as sections are written.
      const page = into.content.split('\n')
      const above = place.at > 0 && (page[place.at - 1] ?? '').trim() !== ''
      const below = place.at < page.length && (page[place.at] ?? '').trim() !== ''
      insertIntoNote(into, [...(above ? [''] : []), ...block, ...(below ? [''] : [])].join('\n'), place.at, '')
    } else insertIntoNote(into, block.join('\n'), place.at, place.indent ?? '')
  } else if (ref.kind === 'section') {
    const idx = into.content.indexOf('\n\n<!-- canvas -->')
    const page = (idx < 0 ? into.content : into.content.slice(0, idx)).replace(/\s+$/, '')
    const tail = idx < 0 ? '' : into.content.slice(idx)
    updateNote(into.id, { content: (page ? page + '\n\n' : '') + block.join('\n') + '\n' + tail })
  } else if (into.type === 'daily') appendToNote(into, block.join('\n'), '', true)
  else appendToNote(into, block.join('\n'), OPEN_THREADS, true, true)
  const after = Object.fromEntries(Object.keys(before).map((id) => [id, get().notes[id]?.content]))
  const undo = () => {
    const now = get().notes
    if (Object.keys(before).some((id) => now[id]?.content !== after[id])) return toast('Those notes have changed since; nothing was undone.')
    undoing = true
    try {
      for (const [id, content] of Object.entries(before)) updateNote(id, { content })
    } finally {
      undoing = false
    }
    toast('Undid the move')
  }
  const what = ref.kind === 'section' ? `“${plainTitle(ref.text.replace(/^#+\s*/, ''))}”` : 'the item'
  const where = place.at === undefined && ref.kind === 'list' && into.type !== 'daily' ? ` › ${OPEN_THREADS}` : ''
  toast(`Moved ${what} to ${displayTitle(target)}${where}`, { label: 'Undo', run: () => (pendingUndo === undo ? undoAction() : undo()) })
  armUndo(undo)
}

/** Move several tasks to one day. For each, the date that made it late is the one changed. */
export function rescheduleTasks(tasks: Task[], date: string) {
  const now = today()
  const done: { before: Task; after: string }[] = []
  for (const task of tasks) {
    const note = get().notes[task.noteId]
    const field = task.due && task.due < now ? 'due' : task.scheduled ? 'scheduled' : 'due'
    const raw = withDetails(task.raw, { [field]: date })
    const content = note && rewriteTask(note.content, task, { raw })
    if (!note || content == null) continue
    updateNote(note.id, { content })
    done.push({ before: task, after: raw })
  }
  if (!done.length) return toast('Those tasks have changed since this list was drawn. Try again.')
  toast(`Moved ${done.length} task${done.length === 1 ? '' : 's'} to ${shortDate(date)}`, {
    label: 'Undo',
    run: () => {
      for (const { before, after } of done) {
        const note = get().notes[before.noteId]
        const content = note && rewriteTask(note.content, { ...before, raw: after }, { raw: before.raw })
        if (note && content != null) updateNote(note.id, { content })
      }
    },
  })
}

/** Tick a task, or change its text, wherever it lives. */
export function updateTask(task: Task, change: { done?: boolean; cancelled?: boolean; raw?: string }) {
  const note = get().notes[task.noteId]
  let content = note && rewriteTask(note.content, task, { ...change, stamp: get().settings.logCompletion })
  if (!note || content == null) return toast('That task has changed since this list was drawn. Try again.')
  // Ticked: a repeating task comes back, and the ticked one goes to the end of its list with the lines under it.
  if ((change.done || change.cancelled) && !isProtectedNote(task.noteId)) content = afterTick(content.split('\n'), [task.line], { sink: get().settings.sinkDoneTasks }).join('\n')
  updateNote(note.id, { content })
}

export async function setAttachmentsFolder(name: string) {
  try {
    const res = await api.setConfig({ attachments: name })
    set({ attachmentsFolder: res.config.attachments, folders: res.folders })
    toast(`New images and files will be saved in “${res.config.attachments}”`)
  } catch (e) {
    toast((e as Error).message)
  }
}

/**
 * Let notes load pictures and embeds from the web, or stop them. The server sends what the page may load with the
 * page itself, so the page is loaded again for the change to apply (unsaved typing is sent first, on pagehide).
 */
export async function setRemoteContent(on: boolean) {
  try {
    const res = await api.setConfig({ remoteContent: on })
    set({ remoteContent: res.config.remoteContent === true })
    location.reload()
  } catch (e) {
    toast((e as Error).message)
  }
}

// ---------- import ----------

export async function importFromObsidian() {
  let source: string | null
  if (desktop?.chooseFolder) source = await desktop.chooseFolder('Choose your Obsidian vault folder')
  else source = await ask({ title: 'Import from Obsidian', message: 'Full path of your Obsidian vault folder on this computer.', placeholder: '~/Documents/Obsidian/My Vault', confirmLabel: 'Next' })
  if (!source?.trim()) return
  const name = source.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Obsidian'
  const dest = await ask({
    title: 'Where should the notes go?',
    message: 'Your Obsidian folders are recreated inside this notebook. Clear the name to put them at the top level. The Obsidian folder itself is not changed.',
    initial: name,
    placeholder: 'Top level',
    confirmLabel: 'Import',
  })
  if (dest === null) return
  for (const id of pending.keys()) await flush(id)
  toast('Importing…')
  try {
    const r = await api.importObsidian(source.trim(), dest.trim())
    set({ notes: mergeNotes(r.notes), folders: r.folders })
    const parts = [`${r.imported} note${r.imported === 1 ? '' : 's'}`]
    if (r.canvases) parts.push(`${r.canvases} canvas${r.canvases === 1 ? '' : 'es'}`)
    if (r.attachments) parts.push(`${r.attachments} file${r.attachments === 1 ? '' : 's'}`)
    const problems = [r.missing && `${r.missing} linked file${r.missing === 1 ? '' : 's'} not found`, r.failed.length && `${r.failed.length} could not be read`].filter(Boolean)
    toast(`Imported ${parts.join(', ')}${problems.length ? ` (${problems.join(', ')})` : ''}`, dest.trim() ? { label: 'Open', run: () => go({ name: 'folder', path: dest.trim() }) } : undefined)
    if (r.failed.length) console.warn('Import problems:', r.failed)
  } catch (e) {
    toast(`Import failed: ${(e as Error).message}`)
  }
}

/** Save a quick capture of a note: always to today's daily note, timestamped if the setting is on. */
export async function captureText(text: string) {
  const body = text.trim()
  if (!body) return
  const note = await addToDaily(body, get().settings.captureTime)
  if (note) toast("Added to today's note", { label: 'Open', run: () => openNote(note.id) })
}

// ---------- folders ----------

export async function createFolder(parent = '') {
  const name = await ask({ title: parent ? `New notebook in ${parent}` : 'New notebook', placeholder: 'Notebook name', confirmLabel: 'Create' })
  if (!name?.trim()) return
  try {
    const res = await api.createFolder(parent ? `${parent}/${name}` : name)
    set({ folders: res.folders })
    go({ name: 'folder', path: res.path })
  } catch (e) {
    toast((e as Error).message)
  }
}

async function saveFolderTags(next: Record<string, string[]>) {
  const res = await api.setConfig({ folderTags: next })
  set({ folderTags: res.config.folderTags || {} })
}

/** Choose the tags for a notebook, and offer to add them to the notes already in it. */
export async function editFolderTags(path: string) {
  const current = get().folderTags[path] || []
  const above = inheritedTags(path).filter((t) => !current.includes(t))
  const answer = await ask({
    title: `Tags for “${path.split('/').pop()}”`,
    message: `Notes created in or moved into this notebook get these tags, written into the note.${above.length ? ` It already inherits ${above.map((t) => '#' + t).join(' ')} from the notebook above.` : ''} Leave empty for none.`,
    initial: current.map((t) => '#' + t).join(' '),
    placeholder: '#meeting #work',
    confirmLabel: 'Save',
  })
  if (answer === null) return
  const tags = [...new Set(answer.split(/[\s,]+/).map((t) => t.replace(/^#/, '')).filter(Boolean))]
  const next = { ...get().folderTags }
  if (tags.length) next[path] = tags
  else delete next[path]
  try {
    await saveFolderTags(next)
  } catch (e) {
    return toast((e as Error).message)
  }
  if (!tags.length) return toast(current.length ? 'This notebook no longer adds tags. Notes keep the tags they have.' : 'No tags set')
  // Notes already here, including in notebooks inside this one, that are missing any of the tags.
  const missing = Object.values(get().notes).filter((n) => (n.folder === path || n.folder.startsWith(path + '/')) && tags.some((t) => !n.tags.includes(t)))
  const label = tags.map((t) => '#' + t).join(' ')
  if (!missing.length) return toast(`New notes in this notebook will be tagged ${label}`)
  const ok = await ask({
    title: `Add ${label} to ${missing.length} existing note${missing.length === 1 ? '' : 's'}?`,
    message: 'The tags are written into each note\'s file. Choose Cancel to tag only notes created or moved here from now on.',
    confirmLabel: `Tag ${missing.length} note${missing.length === 1 ? '' : 's'}`,
    input: false,
  })
  if (ok === null) return toast(`New notes in this notebook will be tagged ${label}`)
  const before = missing.map((n) => ({ id: n.id, tags: n.tags }))
  for (const n of missing) updateNote(n.id, { tags: [...n.tags, ...tags.filter((t) => !n.tags.includes(t))] })
  toast(`Tagged ${missing.length} note${missing.length === 1 ? '' : 's'} with ${label}`, { label: 'Undo', run: () => before.forEach((b) => updateNote(b.id, { tags: b.tags })) })
}

/** Keep notebook tags attached when a notebook is renamed, and drop them when it is deleted. */
function moveFolderTags(from: string, to: string | null) {
  const current = get().folderTags
  const next: Record<string, string[]> = {}
  let changed = false
  for (const [folder, tags] of Object.entries(current)) {
    if (folder === from || folder.startsWith(from + '/')) {
      changed = true
      if (to !== null) next[to + folder.slice(from.length)] = tags
    } else next[folder] = tags
  }
  if (changed) void saveFolderTags(next).catch(() => {})
}

export async function renameFolder(path: string) {
  const parts = path.split('/')
  const name = await ask({ title: 'Rename notebook', initial: parts[parts.length - 1], confirmLabel: 'Rename' })
  if (!name?.trim() || name.trim() === parts[parts.length - 1]) return
  const to = [...parts.slice(0, -1), name.trim()].join('/')
  for (const id of pending.keys()) await flush(id)
  try {
    const res = await api.renameFolder(path, to)
    set({ notes: mergeNotes(res.notes), folders: res.folders })
    moveFolderTags(path, to)
    const r = get().route
    if (r.name === 'folder' && (r.path === path || r.path.startsWith(path + '/'))) {
      go({ name: 'folder', path: to + r.path.slice(path.length) })
    }
  } catch (e) {
    toast((e as Error).message)
  }
}

export async function deleteFolder(path: string) {
  const count = Object.values(get().notes).filter((n) => n.folder === path || n.folder.startsWith(path + '/')).length
  const ok = await ask({
    title: `Delete “${path}”?`,
    message: count ? `${count} note${count === 1 ? '' : 's'} inside will be moved to the trash (Settings → History and deleted notes).` : 'This notebook is empty.',
    confirmLabel: 'Delete',
    danger: true,
    input: false,
  })
  if (ok === null) return
  try {
    const res = await api.deleteFolder(path)
    void refreshTrash()
    moveFolderTags(path, null)
    set((s) => ({ notes: mergeNotes(res.notes), folders: res.folders, tabs: s.tabs.filter((id) => res.notes.some((n) => n.id === id)) }))
    const r = get().route
    if (r.name === 'folder' && (r.path === path || r.path.startsWith(path + '/'))) go({ name: 'all' })
    if (r.name === 'note' && !get().notes[r.id]) go({ name: 'home' })
  } catch (e) {
    toast((e as Error).message)
  }
}

// ---------- ui ----------

let toastId = 0
export function toast(text: string, action?: Toast['action'], opts: { sticky?: boolean } = {}) {
  const id = ++toastId
  // At most three at a time; a sticky one is never pushed out by ordinary ones.
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.sticky), ...s.toasts.filter((t) => !t.sticky).slice(-2), { id, text, action, sticky: opts.sticky }] }))
  if (!opts.sticky) setTimeout(() => dismissToast(id), action ? 7000 : 3500)
}
export const dismissToast = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))

export function ask(options: AskOptions): Promise<string | null> {
  return new Promise((resolve) => {
    set({
      asking: {
        ...options,
        resolve: (v) => {
          set({ asking: null })
          resolve(v)
        },
      },
    })
  })
}

/** Open a menu under a button, or at the pointer for a context menu. */
export function openMenu(e: { currentTarget: EventTarget; clientX: number; clientY: number; type: string; preventDefault(): void }, items: MenuItem[]) {
  e.preventDefault()
  if (e.type === 'contextmenu') return set({ menu: { x: e.clientX, y: e.clientY, items } })
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const alignRight = rect.left > window.innerWidth / 2
  set({ menu: { x: alignRight ? rect.right : rect.left, y: rect.bottom + 6, items, alignRight } })
}

/** Open the date picker under a button. `onPick` gets the chosen day, or null when the date is removed. */
/**
 * What the date picker is for. With `someday` set it also offers Someday, which `onPick` receives as the
 * string "someday"; `someday: 'on'` means the task is already someday.
 */
export interface DatePickOptions {
  title: string
  value?: string
  removeLabel?: string
  someday?: 'on' | 'off'
  onPick: (date: string | null) => void
}

export function openDatePicker(e: { currentTarget: EventTarget }, options: DatePickOptions) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const alignRight = rect.left > window.innerWidth / 2
  set({ datePick: { x: alignRight ? rect.right : rect.left, y: rect.bottom + 6, alignRight, ...options } })
}

export function setPref<K extends 'sidebar' | 'pane' | 'mode' | 'theme' | 'width'>(key: K, value: State[K]) {
  local.set(key, value)
  set({ [key]: value } as Pick<State, K>)
  if (key === 'theme') applyTheme()
}

export const WIDTHS: [string, number][] = [
  ['Narrow', 70],
  ['Standard', 90],
  ['Wide', 120],
  ['Extra wide', 160],
  ['Full width', 0],
]

export async function askPageWidth() {
  const current = get().width
  const value = await ask({
    title: 'Page width',
    message: 'How many characters should fit on one line? (40 to 400)',
    initial: String(current || 90),
    confirmLabel: 'Set width',
  })
  if (value === null) return
  const n = Math.round(Number(value))
  if (!Number.isFinite(n) || n <= 0) return toast('Enter a number of characters, for example 90')
  setPref('width', Math.min(400, Math.max(40, n)))
}

export function pageWidthMenu(): MenuItem[] {
  const current = get().width
  const preset = WIDTHS.some(([, n]) => n === current)
  return [
    ...WIDTHS.map(([label, n]) => ({ label: n ? `${label} · ${n} characters` : label, checked: current === n, onSelect: () => setPref('width', n) })),
    { separator: true },
    { label: preset ? 'Custom…' : `Custom · ${current} characters…`, checked: !preset, onSelect: () => void askPageWidth() },
  ]
}

/**
 * A version of a colour that reads on a dark background: same hue, lightened if it is too dark.
 * Used for the dark theme when no dark colour has been chosen.
 */
export function lightenForDark(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return hex
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (l >= 0.68) return hex
  const d = max - min
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (d !== 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h = (h * 60 + 360) % 360
  // Rebuild at a lightness that stands out on dark, with the saturation eased so it does not glare.
  const L = 0.74
  const S = Math.min(s, 0.82)
  const c = (1 - Math.abs(2 * L - 1)) * S
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  const to = (v: number) => Math.round((v + L - c / 2) * 255).toString(16).padStart(2, '0')
  return `#${to(r1)}${to(g1)}${to(b1)}`
}

/** The colour a text style uses in the given theme; '' when it should follow the theme's text colour. */
export function styleColor(style: TextStyle, dark: boolean): string {
  if (!dark) return style.color
  return style.darkColor || (style.color ? lightenForDark(style.color) : '')
}

/** The computer's own accent colour, when the desktop app can tell us. */
export let systemAccent: string | null = null
if (desktop?.accentColor) {
  const take = (color: string | null) => {
    systemAccent = color
    applyAppearance()
    useStore.setState({ settings: { ...get().settings } })
  }
  void desktop.accentColor().then(take)
  desktop.onAccent?.(take)
}

export function applyAppearance() {
  shortLinks.on = get().settings.shortLinks !== false
  const { accent, font, codeFont, fontSize, fontWeight, lineHeight, styles } = get().settings
  const look = get().settings.look === 'bear' ? 'bear' : 'margin'
  const root = document.documentElement
  root.dataset.accent = accent
  // The Bear style brings its own colours, accent included (in the stylesheet, under data-look).
  root.dataset.look = look
  // "System" takes the colour from the computer's settings; every other accent is defined in the stylesheet.
  if (accent === 'system' && systemAccent && look !== 'bear') root.style.setProperty('--accent', systemAccent)
  else root.style.removeProperty('--accent')
  const dark = root.dataset.theme === 'dark'
  root.dataset.imageBorder = get().settings.imageBorder || 'hairline'
  root.dataset.tableWidth = get().settings.tableWidth || 'fit'
  // With no font chosen, the Bear style uses a rounded, open sans-serif like Bear's own.
  root.style.setProperty('--doc-font', look === 'bear' && (!font || font === 'system') ? BEAR_FONT : fontCss(font))
  root.style.setProperty('--mono', fontCss(codeFont, true))
  root.style.setProperty('--doc-size', `${fontSize}px`)
  root.style.setProperty('--doc-weight', String(fontWeight))
  // The rest of the app (sidebar, lists, task panels) follows the same weight, so notes and the UI around them match.
  // It stops short of bold so headings and selected items in the UI still stand out.
  root.style.setProperty('--ui-weight', String(Math.min(fontWeight, 540)))
  // Labels (navigation, tabs, panel titles) never drop below medium: small text in a thin weight looks spindly, most of all on a dark background.
  root.style.setProperty('--label-weight', String(Math.max(500, Math.min(fontWeight, 560))))
  root.style.setProperty('--list-indent', `${get().settings.listIndent ?? 28}px`)
  root.dataset.bullet = get().settings.bulletSize ?? 'medium'
  root.dataset.cursor = get().settings.cursorStyle ?? 'block'
  root.style.setProperty('--list-guide', get().settings.indentGuides === false ? 'transparent' : 'var(--border-strong)')
  // Bullets and list numbers take the Heading 2 colour when one is set.
  root.style.setProperty('--list-marker', (styles?.h2 && styleColor(styles.h2, dark)) || (look === 'bear' ? 'var(--accent)' : 'var(--text-3)'))
  for (const [key] of STYLE_KEYS) {
    const style = { ...DEFAULT_STYLES[key], ...styles?.[key] }
    root.style.setProperty(`--${key}-color`, styleColor(style, dark) || 'inherit')
    root.style.setProperty(`--${key}-size`, `${style.size / 100}em`)
  }
  root.style.setProperty('--doc-leading', String(lineHeight))
  root.style.setProperty('--para-space', `${get().settings.paragraphSpacing || 0}em`)
  applyColorTheme(dark)
  reportWindowTheme()
}

let windowThemeSent = ''
/**
 * On Linux the title bar and menu bar are GTK's: tell the app the page's appearance and background colour whenever
 * they change, so those follow the theme. "system" is passed on as it is, so the computer's own change still arrives.
 */
function reportWindowTheme() {
  if (!desktop?.setWindowTheme || !document.body) return
  const parts = (getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g) || []).map(Number)
  // No colour, or a transparent one: say only light or dark.
  const color = parts.length >= 3 && parts[3] !== 0 ? (parts.slice(0, 3).map(Math.round) as [number, number, number]) : null
  const mode = get().theme
  const key = `${mode} ${color}`
  if (key === windowThemeSent) return
  windowThemeSent = key
  desktop.setWindowTheme(mode, color)
}

/** The colour theme for the light or the dark appearance, if one is chosen and in the notes folder. */
export function activeColorTheme(dark = document.documentElement.dataset.theme === 'dark'): ColorTheme | undefined {
  const name = dark ? get().settings.themeDark : get().settings.themeLight
  return name ? get().colorThemes.find((t) => t.name === name) : undefined
}

/**
 * Put the chosen colour theme's colours on the page (inline on the root, so they win over the stylesheet and the
 * Bear style), or take them all off. Headings and list markers keep a colour set in Text styles.
 */
function applyColorTheme(dark: boolean) {
  const root = document.documentElement
  for (const v of THEME_VAR_NAMES) root.style.removeProperty(v)
  const t = activeColorTheme(dark)
  if (!t) {
    delete root.dataset.colorTheme
    return
  }
  root.dataset.colorTheme = t.name
  const vars = themeVars(t.theme)
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)
  const styles = get().settings.styles
  for (const [key] of STYLE_KEYS) {
    // The theme's colour for this heading level (else its one heading colour), or for bold or italic text; a colour
    // set in Text styles wins.
    const color = /^h\d$/.test(key) ? vars[`--theme-${key}`] || vars['--theme-heading'] : vars[`--theme-${key}`] || ''
    if (!color) continue
    const style = { ...DEFAULT_STYLES[key], ...styles?.[key] }
    if (!styleColor(style, dark)) root.style.setProperty(`--${key}-color`, color)
  }
  if (!(styles?.h2 && styleColor(styles.h2, dark))) root.style.setProperty('--list-marker', vars['--theme-list-marker'])
}

/** Read the colour themes in the notes folder, and apply the chosen one. */
export async function loadThemes() {
  try {
    const { themes, bear } = await api.themes()
    set({ colorThemes: withBuiltInThemes(themes), bearInstalled: bear })
    applyAppearance()
  } catch {
    /* an older server, or none: no themes */
  }
}

/** Replace the list of themes after an import or removal, and apply the chosen one. */
export function setColorThemes(themes: ColorTheme[]) {
  set({ colorThemes: withBuiltInThemes(themes) })
  applyAppearance()
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  const settings = { ...get().settings, [key]: value }
  local.set('settings', settings)
  set({ settings })
  applyAppearance()
}

export function resetSettings() {
  local.set('settings', DEFAULT_SETTINGS)
  set({ settings: { ...DEFAULT_SETTINGS } })
  applyAppearance()
  setPref('theme', 'system')
  setPref('mode', 'edit')
  setPref('width', 90)
}

export function applyTheme() {
  const t = get().theme
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  // Text style colours differ between the themes.
  applyAppearance()
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme)

export const ui = (patch: Partial<Pick<State, 'palette' | 'capture' | 'help' | 'prefs' | 'themeGallery' | 'historyFor' | 'menu' | 'lightbox' | 'datePick'>>) => set(patch)
