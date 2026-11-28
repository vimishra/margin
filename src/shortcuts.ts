// App-level keyboard shortcuts. Each action has a default key combination, which can be
// overridden in Settings → Shortcuts. Combos are written like "Mod+Shift+N", where Mod is ⌘ on a Mac and Ctrl elsewhere.
import { desktop } from './desktop'
import { isMac } from './lib/util'
import { useStore } from './store'

export interface ShortcutDef {
  id: string
  label: string
  group: 'Navigate' | 'Create' | 'In a note' | 'App'
  /** Default in a browser, where ⌘N, ⌘W and ⌘T belong to the browser itself. */
  web: string
  /** Default in the desktop app, when it differs. */
  desktop?: string
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'search', label: 'Search, switch notes, run commands', group: 'Navigate', web: 'Mod+K' },
  { id: 'back', label: 'Back', group: 'Navigate', web: 'Mod+[' },
  { id: 'forward', label: 'Forward', group: 'Navigate', web: 'Mod+]' },
  { id: 'home', label: 'Home', group: 'Navigate', web: 'Alt+H', desktop: 'Mod+Shift+H' },
  { id: 'daily', label: "Today's daily note", group: 'Navigate', web: 'Alt+D', desktop: 'Mod+D' },
  { id: 'journal', label: 'Journal (all daily notes on one page)', group: 'Navigate', web: 'Alt+J', desktop: 'Mod+J' },
  { id: 'calendar', label: 'Calendar', group: 'Navigate', web: 'Alt+L', desktop: 'Mod+Shift+L' },
  { id: 'all', label: 'All notes', group: 'Navigate', web: 'Alt+A', desktop: 'Mod+Shift+A' },
  { id: 'tasks', label: 'Tasks', group: 'Navigate', web: 'Alt+I', desktop: 'Mod+Shift+T' },
  { id: 'research', label: 'Research', group: 'Navigate', web: 'Alt+R' },
  { id: 'goscratch', label: 'Scratch', group: 'Navigate', web: '' },
  { id: 'gotriage', label: 'Triage', group: 'Navigate', web: '' },
  { id: 'goreview', label: 'Weekly review', group: 'Navigate', web: '' },
  { id: 'gotrash', label: 'Recently deleted', group: 'Navigate', web: '' },
  { id: 'prevTab', label: 'Previous tab', group: 'Navigate', web: 'Alt+[', desktop: 'Mod+Shift+[' },
  { id: 'nextTab', label: 'Next tab', group: 'Navigate', web: 'Alt+]', desktop: 'Mod+Shift+]' },
  { id: 'tabList', label: 'Show all open tabs', group: 'Navigate', web: '' },
  { id: 'closeOthers', label: 'Close all other tabs', group: 'Navigate', web: '' },
  { id: 'closeAll', label: 'Close all tabs', group: 'Navigate', web: '' },
  { id: 'closeTab', label: 'Close tab', group: 'Navigate', web: 'Alt+W', desktop: 'Mod+W' },
  { id: 'new', label: 'New note', group: 'Create', web: 'Alt+N', desktop: 'Mod+N' },
  { id: 'capture', label: 'Quick capture', group: 'Create', web: 'Alt+C', desktop: 'Mod+Shift+C' },
  { id: 'captureTask', label: 'Quick task (capture a task)', group: 'Create', web: 'Alt+Shift+C', desktop: 'Mod+Alt+C' },
  { id: 'todoistCheck', label: 'Todoist: check for new tasks now', group: 'Create', web: '' },
  { id: 'scratch', label: 'New scratch note', group: 'Create', web: 'Alt+S', desktop: 'Mod+Alt+N' },
  { id: 'canvas', label: 'New canvas', group: 'Create', web: '', desktop: 'Mod+Shift+N' },
  { id: 'meeting', label: 'New meeting note', group: 'Create', web: 'Alt+T', desktop: 'Mod+Shift+M' },
  { id: 'person', label: 'New person note (1:1s)', group: 'Create', web: '' },
  { id: 'entry', label: "Add today's meeting entry to a person note", group: 'In a note', web: '' },
  { id: 'template', label: 'New note from a template', group: 'Create', web: '' },
  { id: 'article', label: 'New research note', group: 'Create', web: '' },
  { id: 'folder', label: 'New notebook', group: 'Create', web: '' },
  { id: 'side', label: 'Open to the side, or close the side pane', group: 'In a note', web: 'Mod+Alt+\\' },
  { id: 'swap', label: 'Swap the two panes', group: 'In a note', web: '' },
  { id: 'taskToDay', label: "Task: move to a day's note", group: 'In a note', web: '' },
  { id: 'externalEditor', label: 'Open in external editor (desktop app)', group: 'In a note', web: '', desktop: 'Mod+Shift+E' },
  // ⌃Tab, as in most editors; a browser keeps ⌃Tab for its own tabs, so the browser app uses ⌥`.
  { id: 'otherPane', label: 'Switch to the other pane', group: 'Navigate', web: 'Alt+`', desktop: isMac ? 'Ctrl+Tab' : 'Mod+Tab' },
  { id: 'outline', label: 'Jump to a heading', group: 'In a note', web: 'Mod+Shift+O' },
  { id: 'blockLink', label: 'Copy link to this block (or heading)', group: 'In a note', web: '' },
  { id: 'isearch', label: 'Search in this note as you type', group: 'In a note', web: isMac ? 'Ctrl+S' : 'Mod+S' },
  { id: 'isearchBack', label: 'Search backward in this note', group: 'In a note', web: isMac ? 'Ctrl+R' : 'Mod+R' },
  { id: 'h1', label: 'Heading 1', group: 'In a note', web: 'Mod+Alt+1', desktop: 'Mod+1' },
  { id: 'h2', label: 'Heading 2', group: 'In a note', web: 'Mod+Alt+2', desktop: 'Mod+2' },
  { id: 'h3', label: 'Heading 3', group: 'In a note', web: 'Mod+Alt+3', desktop: 'Mod+3' },
  { id: 'h4', label: 'Heading 4', group: 'In a note', web: 'Mod+Alt+4', desktop: 'Mod+4' },
  { id: 'h5', label: 'Heading 5', group: 'In a note', web: 'Mod+Alt+5', desktop: 'Mod+5' },
  { id: 'mdlink', label: 'Insert a web link', group: 'In a note', web: 'Alt+K', desktop: 'Mod+L' },
  { id: 'bullet', label: 'Bulleted list', group: 'In a note', web: 'Mod+Shift+8' },
  { id: 'numbered', label: 'Numbered list', group: 'In a note', web: 'Mod+Shift+7' },
  { id: 'task', label: 'Task list', group: 'In a note', web: 'Mod+Shift+9' },
  { id: 'done', label: 'Tick or untick the task', group: 'In a note', web: 'Mod+Enter' },
  // Not ⌥⌘H, which macOS keeps for Hide Others; ⇧⌘H is Home.
  { id: 'highlight', label: 'Highlight (==text==)', group: 'In a note', web: isMac ? 'Mod+Ctrl+H' : 'Mod+Alt+H' },
  { id: 'taskCancel', label: 'Task: cancel or reopen', group: 'In a note', web: 'Mod+Alt+Enter' },
  { id: 'taskToday', label: 'Task: move to today (plan it for today)', group: 'In a note', web: 'Alt+Shift+T', desktop: 'Mod+Alt+T' },
  { id: 'taskWhen', label: 'Task: when (planned day or Someday)', group: 'In a note', web: 'Alt+Shift+S', desktop: 'Mod+Shift+S' },
  { id: 'taskDue', label: 'Task: due date', group: 'In a note', web: 'Alt+Shift+D', desktop: 'Mod+Shift+D' },
  { id: 'taskPriority', label: 'Task: change priority (P1, P2, P3, none)', group: 'In a note', web: 'Alt+Shift+P', desktop: 'Mod+Shift+P' },
  // Not ⌥⌘M, which macOS keeps for Minimize All.
  { id: 'taskMove', label: 'Task: move to a note (in the triage note, where its rules send it)', group: 'In a note', web: isMac ? 'Mod+Ctrl+M' : 'Mod+Alt+M' },
  { id: 'taskMoveTo', label: 'Task: move to a note you pick', group: 'In a note', web: isMac ? 'Mod+Ctrl+Shift+M' : 'Mod+Alt+Shift+M' },
  { id: 'foldToggle', label: 'Fold or unfold here', group: 'In a note', web: "Mod+'" },
  { id: 'fold', label: 'Fold (again: fold the section around it)', group: 'In a note', web: 'Mod+Alt+Up' },
  { id: 'unfold', label: 'Unfold', group: 'In a note', web: 'Mod+Alt+Down' },
  { id: 'foldAll', label: 'Fold all', group: 'In a note', web: '' },
  { id: 'dayTasks', label: 'Fold or unfold Tasks for this day (under a daily note)', group: 'In a note', web: 'Alt+Y', desktop: 'Mod+Shift+Y' },
  { id: 'unfoldAll', label: 'Unfold all', group: 'In a note', web: '' },
  { id: 'foldBelow', label: 'Fold below this level', group: 'In a note', web: '' },
  { id: 'extract', label: 'Extract to a new note', group: 'In a note', web: '' },
  { id: 'moveSection', label: 'Move this section to another note', group: 'In a note', web: '' },
  { id: 'toNotebook', label: 'Turn this note into a notebook', group: 'In a note', web: '' },
  { id: 'merge', label: 'Merge this note into another', group: 'In a note', web: '' },
  { id: 'archiveSection', label: 'Archive done tasks in this section', group: 'In a note', web: '' },
  { id: 'archiveNote', label: 'Archive done tasks in this note', group: 'In a note', web: '' },
  { id: 'archiveProject', label: 'Move this note to the Archive', group: 'In a note', web: '' },
  { id: 'archiveAll', label: 'Archive done tasks in all notes', group: 'App', web: '' },
  { id: 'foldLevel1', label: 'Fold to level 1', group: 'In a note', web: '' },
  { id: 'foldLevel2', label: 'Fold to level 2', group: 'In a note', web: '' },
  { id: 'foldLevel3', label: 'Fold to level 3', group: 'In a note', web: '' },
  { id: 'carryTop3', label: 'Move unfinished Top 3 to today', group: 'In a note', web: '' },
  { id: 'mode', label: 'Switch between writing and read-only', group: 'In a note', web: 'Mod+E' },
  { id: 'view', label: 'Switch between page and canvas', group: 'In a note', web: '' },
  { id: 'pane', label: 'Backlinks and outline pane', group: 'In a note', web: 'Mod+.' },
  { id: 'history', label: 'Version history', group: 'In a note', web: 'Alt+V' },
  { id: 'move', label: 'Move to notebook', group: 'In a note', web: 'Alt+M' },
  { id: 'rename', label: 'Rename', group: 'In a note', web: 'F2' },
  { id: 'duplicate', label: 'Duplicate', group: 'In a note', web: '' },
  { id: 'addTag', label: 'Add a tag to this note', group: 'In a note', web: 'Alt+G', desktop: 'Mod+T' },
  { id: 'copyLink', label: 'Copy a link to this note', group: 'In a note', web: '' },
  { id: 'pin', label: 'Pin or unpin', group: 'In a note', web: '' },
  { id: 'expdf', label: 'Export as PDF', group: 'In a note', web: '', desktop: 'Mod+P' },
  { id: 'delete', label: 'Delete (move to trash)', group: 'In a note', web: '' },
  { id: 'sidebar', label: 'Show or hide the sidebar', group: 'App', web: 'Mod+\\' },
  { id: 'prefs', label: 'Settings', group: 'App', web: 'Mod+,' },
  { id: 'help', label: 'Keyboard shortcuts', group: 'App', web: '' },
]

const CODE_KEYS: Record<string, string> = {
  BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Backslash: '\\', Slash: '/', Semicolon: ';', Quote: "'",
  Minus: '-', Equal: '=', Backquote: '`', Space: 'Space', Enter: 'Enter', Tab: 'Tab',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
}

/** The combination being pressed, or null while only modifier keys are down. Uses the physical key, so ⌥N is "Alt+N" and not "˜". */
export function eventCombo(e: KeyboardEvent): string | null {
  let key = CODE_KEYS[e.code]
  if (!key) {
    const m = /^(?:Key([A-Z])|Digit(\d)|(F\d{1,2}))$/.exec(e.code)
    if (m) key = m[1] || m[2] || m[3]
    // Some keyboards and remote sessions do not report a physical key: fall back to the character.
    else if (!e.code && e.key.length === 1 && e.key !== ' ') key = e.key.toUpperCase()
    else return null
  }
  const parts: string[] = []
  if (isMac ? e.metaKey : e.ctrlKey) parts.push('Mod')
  if (isMac && e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  return [...parts, key].join('+')
}

/** A shortcut needs a modifier (or a function key), otherwise it would fire while typing. */
export const isUsable = (combo: string) => /^(Mod|Ctrl|Alt)\+/.test(combo) || /^(Shift\+)?F\d+$/.test(combo)

const SYMBOLS: Record<string, string> = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↵', Up: '↑', Down: '↓', Left: '←', Right: '→' }

/** "Mod+Shift+N" → "⇧⌘N" on a Mac, "Ctrl+Shift+N" elsewhere. */
export function formatCombo(combo: string): string {
  if (!combo) return ''
  const parts = combo.split('+').filter(Boolean)
  // A literal "+" key leaves an empty last part.
  if (combo.endsWith('+')) parts.push('+')
  if (!isMac) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+')
  const key = parts.pop()!
  const order = ['Ctrl', 'Alt', 'Shift', 'Mod']
  return order.filter((m) => parts.includes(m)).map((m) => SYMBOLS[m]).join('') + (SYMBOLS[key] ?? key)
}

export const defaultCombo = (def: ShortcutDef) => (desktop ? def.desktop ?? def.web : def.web)

/** Current combo for every action: the default unless changed in settings ('' means none). */
export function bindings(): Record<string, string> {
  const overrides = useStore.getState().settings.shortcuts || {}
  const out: Record<string, string> = {}
  for (const def of SHORTCUT_DEFS) out[def.id] = def.id in overrides ? overrides[def.id] : defaultCombo(def)
  return out
}

export function actionFor(combo: string): string | undefined {
  const map = bindings()
  return Object.keys(map).find((id) => map[id] === combo)
}

/** Display form of an action's shortcut, for menus and tooltips. Empty when it has none. */
export const hint = (id: string) => formatCombo(bindings()[id] || '')

/** True while Settings is waiting for the user to press a new shortcut. */
export const recording = { active: false }

/** Tell the desktop app's menu bar which shortcuts to show. */
export function syncDesktopMenu() {
  if (!desktop?.setShortcuts) return
  const out: Record<string, string> = {}
  for (const [id, combo] of Object.entries(bindings())) {
    if (combo) out[id] = combo.replace(/\bMod\b/, 'CmdOrCtrl').replace(/\+$/, '+Plus')
  }
  desktop.setShortcuts(out)
}
