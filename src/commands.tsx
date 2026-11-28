import type { ReactNode } from 'react'
import {
  BookMarked,
  BookOpen,
  Highlighter,
  Palette,
  CalendarDays,
  Download,
  FilePlus2,
  Files,
  FolderInput,
  History,
  Home,
  Hourglass,
  Columns2,
  Copy,
  FolderOpen,
  Hash,
  Link2,
  PenLine,
  X,
  Keyboard,
  ListTree,
  Search,
  List,
  ListChecks,
  Filter,
  ListOrdered,
  LayoutTemplate,
  Users,
  Settings2,
  LayoutDashboard,
  Moon,
  PanelLeft,
  PanelRight,
  Pin,
  Sun,
  SunMoon,
  Trash2,
  Zap,
  CalendarCheck,
  FolderPlus,
  Combine,
  Archive,
  Workflow,
  Heading,
  BookOpenText,
  User,
  CalendarPlus,
  ChevronsDownUp,
  ChevronsUpDown,
  SquareX,
  RefreshCw,
  ListFilter,
  SquarePen,
} from 'lucide-react'
import { pickMergeTarget, turnIntoNotebook } from './refactor'
import { importFromTodoist } from './todoist'
import { archiveEverywhere, archiveHere, archiveProject } from './archive'
import { addTag, closeAllTabs, closeOtherTabs, duplicateNote, renameNote, toast, askPageWidth, closeSide, createFolder, currentNote, openSide, swapPanes, switchPane, importFromObsidian, carryTop3, newMeeting, newPerson, addMeetingEntry, deleteNote, go, newNote, openDaily, setPref, ui, updateNote, useStore } from './store'
import { exportHtml, exportMarkdown, exportPdf, exportWord } from './lib/export'
import { ALT, MOD } from './lib/util'
import { SHORTCUT_DEFS, hint } from './shortcuts'
import { desktop, fileManager } from './desktop'
import { canOpenExternally, openInExternalEditor } from './externalEditor'
import { TASK_FILTERS } from './lib/tasks'
import { listColor, listIcon } from './components/listIcons'

/** Opens one of the guides: a window of its own in the desktop app, a new tab in a browser. */
export const openGuide = (page: 'user-guide' | 'design' | 'operations' | 'triage') => void window.open(`/docs/${page}.html`, '_blank')

export interface Command {
  id: string
  label: string
  icon: ReactNode
  hint?: string
  keywords?: string
  run: () => void
}

const format = (kind: string) => window.dispatchEvent(new CustomEvent('margin:format', { detail: kind }))

export function toggleMode() {
  const s = useStore.getState()
  setPref('mode', s.mode === 'read' ? 'edit' : 'read')
}

export function commands(): Command[] {
  const s = useStore.getState()
  const note = currentNote()
  const daily = note?.type === 'daily'
  const i = (El: typeof Home) => <El size={16} />
  const list: Command[] = [
    { id: 'new', label: 'New note', icon: i(FilePlus2), hint: `${ALT}N`, keywords: 'create page', run: () => newNote('note') },
    { id: 'capture', label: 'Quick capture', icon: i(Zap), hint: `${ALT}C`, keywords: 'jot daily note today', run: () => ui({ capture: 'note' }) },
    { id: 'captureTask', label: 'Quick task', icon: i(ListChecks), keywords: 'capture todo add task inbox things quick entry', run: () => ui({ capture: 'task' }) },
    { id: 'todoistCheck', label: 'Todoist: check for new tasks now', icon: i(RefreshCw), keywords: 'sync import phone mobile fetch pull inbox', run: () => void importFromTodoist(false) },
    { id: 'daily', label: "Open today's daily note", icon: i(CalendarCheck), hint: `${ALT}D`, keywords: 'journal today', run: () => openDaily() },
    { id: 'scratch', label: 'New scratch note', icon: i(Hourglass), hint: `${ALT}S`, keywords: 'temporary expire', run: () => newNote('scratch') },
    { id: 'canvas', label: 'New canvas', icon: i(LayoutDashboard), keywords: 'board whiteboard', run: () => newNote('canvas') },
    { id: 'meeting', label: 'New meeting note', icon: i(Users), keywords: 'minutes template', run: () => void newMeeting() },
    { id: 'person', label: 'New person note', icon: i(User), keywords: '1:1 one on one people 1-1', run: () => void newPerson() },
    { id: 'template', label: 'New note from a template…', icon: i(LayoutTemplate), keywords: 'templates', run: () => ui({ palette: { mode: 'template' } }) },
    { id: 'article', label: 'New research note', icon: i(BookMarked), keywords: 'article link clip', run: () => newNote('article') },
    { id: 'folder', label: 'New notebook', icon: i(FolderPlus), keywords: 'folder', run: () => createFolder() },
    { id: 'home', label: 'Go to Home', icon: i(Home), hint: `${ALT}H`, run: () => go({ name: 'home' }) },
    { id: 'journal', label: 'Go to Journal', icon: i(BookOpenText), keywords: 'daily notes scroll roam all days', run: () => go({ name: 'journal' }) },
    { id: 'calendar', label: 'Go to Calendar', icon: i(CalendarDays), hint: `${ALT}L`, run: () => go({ name: 'calendar' }) },
    { id: 'carryTop3', label: 'Move unfinished Top 3 to today', icon: i(CalendarCheck), keywords: 'carry forward roll over yesterday daily', run: () => carryTop3(undefined, true) },
    { id: 'tasks', label: 'Go to Tasks', icon: i(ListChecks), keywords: 'action items todo due overdue', run: () => go({ name: 'tasks' }) },
    // Every list in the Tasks view, and every saved filter, so ⌘K can open them by name: "inbox", "upcoming".
    ...TASK_FILTERS.map(([f, label, title]): Command => ({
      id: `tasks:${f}`,
      label: `Tasks: ${label}`,
      icon: <span className="list-tint" style={{ color: listColor(f) }}>{listIcon(f, 16) ?? i(ListChecks)}</span>,
      keywords: `go to list task ${title.toLowerCase()}${f === 'done' ? ' done finished completed' : f === 'undated' ? ' undated' : ''}`,
      run: () => go({ name: 'tasks', view: f === 'open' ? undefined : f }),
    })),
    ...s.settings.taskViews.map((v): Command => ({
      id: `tasks:s:${v.id}`,
      label: `Tasks: ${v.name}`,
      icon: i(Filter),
      keywords: 'go to list task saved filter',
      run: () => go({ name: 'tasks', view: `s:${v.id}` }),
    })),
    { id: 'archiveAll', label: 'Archive done tasks in all notes…', icon: i(Archive), keywords: 'archive ticked completed finished tasks logbook clean tidy', run: () => void archiveEverywhere() },
    { id: 'all', label: 'Go to All notes', icon: i(Files), hint: `${ALT}A`, run: () => go({ name: 'all' }) },
    { id: 'goscratch', label: 'Go to Scratch', icon: i(Hourglass), run: () => go({ name: 'scratch' }) },
    { id: 'gotriage', label: 'Go to Triage', icon: i(ListFilter), keywords: 'triage suggestions mail chat bugs review inbox', run: () => go({ name: 'tasks', view: 'triage' }) },
    { id: 'goreview', label: 'Go to Weekly review', icon: i(CalendarCheck), keywords: 'weekly review focus important projects stalled balance plan week', run: () => go({ name: 'review' }) },
    { id: 'gotrash', label: 'Go to Recently deleted', icon: i(Trash2), keywords: 'trash bin deleted restore undelete recover', run: () => go({ name: 'trash' }) },
    { id: 'research', label: 'Go to Research', icon: i(BookMarked), hint: `${ALT}R`, run: () => go({ name: 'research' }) },
  ]
  // The tab commands are offered wherever there are tabs, not only while a note is in front.
  // "Other" tabs need a note tab in front to keep; from Home, Tasks and the like, only "all" makes sense.
  const sideActive = s.activePane === 'side' && !!s.side
  const paneTabs = sideActive ? s.sideTabs : s.tabs
  const onTab = sideActive || s.route.name === 'note'
  if (onTab && paneTabs.length > 1) list.push({ id: 'closeOthers', label: 'Close all other tabs', icon: i(X), keywords: 'tabs', run: () => closeOtherTabs() })
  if (paneTabs.length) list.push({ id: 'tabList', label: 'Show all open tabs…', icon: i(ListTree), keywords: 'tabs list find switch', run: () => ui({ palette: { mode: 'tabs', pane: sideActive ? 'side' : 'main' } }) })
  if (s.side) list.push({ id: 'otherPane', label: 'Switch to the other pane', icon: i(Columns2), keywords: 'split side pane focus jump move left right', run: () => switchPane() })
  if (paneTabs.length) list.push({ id: 'closeAll', label: 'Close all tabs', icon: i(X), keywords: 'tabs', run: () => closeAllTabs() })
  if (note) {
    list.push(
      { id: 'side', label: s.side ? 'Close the side pane' : 'Open this note to the side', icon: i(Columns2), keywords: 'split pane two', run: () => (s.side ? closeSide() : openSide(note.id)) },
      ...(s.side ? [{ id: 'swap', label: 'Swap the two panes', icon: i(Columns2), keywords: 'split side', run: () => swapPanes() }] : []),
      { id: 'entry', label: "Add today's meeting entry", icon: i(CalendarPlus), keywords: '1:1 person dated heading', run: () => addMeetingEntry(note.id) },
      { id: 'blockLink', label: 'Copy link to this block', icon: i(Link2), keywords: 'block reference ^ heading section link anchor paragraph', run: () => format('blockLink') },
      { id: 'outline', label: 'Jump to a heading…', icon: i(ListTree), keywords: 'outline index contents toc section', run: () => ui({ palette: { mode: 'outline', noteId: note.id } }) },
      { id: 'isearch', label: 'Search in this note', icon: i(Search), keywords: 'find incremental isearch', run: () => window.dispatchEvent(new CustomEvent('margin:isearch', { detail: 'forward' })) },
      { id: 'isearchBack', label: 'Search backward in this note', icon: i(Search), keywords: 'find reverse', run: () => window.dispatchEvent(new CustomEvent('margin:isearch', { detail: 'back' })) },
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, label: `Heading ${n}`, icon: i(Heading), keywords: `title section h${n} ${'#'.repeat(n)}`, run: () => format(`h${n}`) })),
      { id: 'highlight', label: 'Highlight', icon: i(Highlighter), keywords: 'mark marker yellow ==', run: () => format('highlight') },
      { id: 'mdlink', label: 'Insert a web link', icon: i(Link2), keywords: 'url hyperlink markdown', run: () => format('mdlink') },
      { id: 'bullet', label: 'Bulleted list', icon: i(List), keywords: 'unordered bullets', run: () => format('bullet') },
      { id: 'numbered', label: 'Numbered list', icon: i(ListOrdered), keywords: 'ordered numbers', run: () => format('numbered') },
      { id: 'task', label: 'Task list', icon: i(ListChecks), keywords: 'todo checkbox', run: () => format('task') },
      { id: 'taskToday', label: 'Task: move to today', icon: i(CalendarCheck), keywords: 'plan schedule when today', run: () => format('taskToday') },
      { id: 'taskWhen', label: 'Task: when…', icon: i(CalendarDays), keywords: 'plan schedule planned day someday reschedule', run: () => format('taskWhen') },
      { id: 'taskDue', label: 'Task: due date…', icon: i(CalendarDays), keywords: 'deadline', run: () => format('taskDue') },
      { id: 'taskMove', label: 'Task: move to a note', icon: i(FolderInput), keywords: 'file refile project workstream open threads triage rules', run: () => format('taskMove') },
      { id: 'taskToDay', label: "Task: move to a day's note…", icon: i(CalendarPlus), keywords: 'daily note day plan date calendar planned move schedule', run: () => format('taskToDay') },
      { id: 'taskMoveTo', label: 'Task: move to a note you pick…', icon: i(FolderInput), keywords: 'file refile project workstream open threads triage', run: () => format('taskMoveTo') },
      { id: 'taskPriority', label: 'Task: change priority', icon: i(ListChecks), keywords: 'p1 p2 p3 importance', run: () => format('taskPriority') },
      { id: 'done', label: 'Tick or untick this task', icon: i(ListChecks), keywords: 'complete done check toggle finish', run: () => format('done') },
      { id: 'taskCancel', label: 'Task: cancel or reopen', icon: i(SquareX), keywords: 'drop abandon won\'t do not doing cancelled reopen', run: () => format('taskCancel') },
      { id: 'foldToggle', label: 'Fold or unfold here', icon: i(ChevronsDownUp), keywords: 'collapse expand section heading list outline', run: () => format('foldToggle') },
      { id: 'fold', label: 'Fold', icon: i(ChevronsDownUp), keywords: 'collapse hide section heading list', run: () => format('fold') },
      { id: 'unfold', label: 'Unfold', icon: i(ChevronsUpDown), keywords: 'expand show section heading list', run: () => format('unfold') },
      { id: 'foldAll', label: 'Fold all sections and lists', icon: i(ChevronsDownUp), keywords: 'collapse everything outline overview', run: () => format('foldAll') },
      { id: 'unfoldAll', label: 'Unfold all', icon: i(ChevronsUpDown), keywords: 'expand everything show', run: () => format('unfoldAll') },
      { id: 'dayTasks', label: 'Fold or unfold Tasks for this day', icon: i(ListChecks), keywords: 'collapse expand daily note panel due planned overdue', run: () => window.dispatchEvent(new CustomEvent('margin:dayTasks')) },
      { id: 'extract', label: 'Extract to a new note', icon: i(FilePlus2), keywords: 'refactor split selection section move out link', run: () => format('extract') },
      { id: 'moveSection', label: 'Move this section to another note…', icon: i(FolderInput), keywords: 'refactor heading section move', run: () => format('moveSection') },
      ...(note.type === 'note' ? [{ id: 'toNotebook', label: 'Turn this note into a notebook…', icon: i(FolderPlus), keywords: 'refactor split sections headings folder notebook', run: () => void turnIntoNotebook() }] : []),
      { id: 'archiveSection', label: 'Archive done tasks in this section', icon: i(Archive), keywords: 'archive ticked completed finished tasks heading clean tidy', run: () => format('archiveSection') },
      { id: 'archiveNote', label: 'Archive done tasks in this note', icon: i(Archive), keywords: 'archive ticked completed finished tasks clean tidy', run: () => archiveHere('note') },
      ...(note.type === 'note' ? [{ id: 'archiveProject', label: 'Move this note to the Archive', icon: i(Archive), keywords: 'archive project finished done complete notebook', run: () => void archiveProject() }] : []),
      { id: 'merge', label: 'Merge this note into another…', icon: i(Combine), keywords: 'refactor combine join append', run: () => pickMergeTarget() },
      { id: 'foldBelow', label: 'Fold below this level', icon: i(ChevronsDownUp), keywords: 'collapse outline org headings depth deeper', run: () => format('foldBelow') },
      ...[1, 2, 3].map((n) => ({ id: `foldLevel${n}`, label: `Fold to level ${n} (${['# headings only', '# and ## headings', '# to ### headings'][n - 1]})`, icon: i(ChevronsDownUp), keywords: 'collapse outline org headings depth overview', run: () => format(`foldLevel${n}`) })),
      { id: 'mode', label: s.mode === 'read' ? 'Switch to writing' : 'Switch to reading', icon: i(BookOpen), hint: `${MOD}E`, keywords: 'preview edit', run: toggleMode },
      { id: 'view', label: note.view === 'canvas' ? 'Show page' : 'Show canvas', icon: i(LayoutDashboard), keywords: 'board', run: () => updateNote(note.id, { view: note.view === 'canvas' ? '' : 'canvas' }) },
      ...(daily ? [] : [{ id: 'rename', label: 'Rename this note…', icon: i(PenLine), keywords: 'title name', run: () => void renameNote(note.id) }]),
      { id: 'duplicate', label: 'Duplicate this note', icon: i(Copy), keywords: 'copy clone', run: () => void duplicateNote(note.id) },
      { id: 'addTag', label: 'Add a tag to this note…', icon: i(Hash), keywords: 'label', run: () => addTag(note.id) },
      {
        id: 'copyLink',
        label: 'Copy a link to this note',
        icon: i(Link2),
        keywords: 'wikilink reference',
        run: () => navigator.clipboard.writeText(`[[${note.title}]]`).then(() => toast('Link copied. Paste it into another note.'), () => toast('Could not copy')),
      },
      ...(canOpenExternally() ? [{ id: 'externalEditor', label: 'Open in external editor', icon: i(SquarePen), keywords: 'emacs neomacs vscode code vim editor external open outside', run: () => void openInExternalEditor() }] : []),
      ...(desktop ? [{ id: 'reveal', label: `Show this note's file in ${fileManager}`, icon: i(FolderOpen), keywords: 'finder file explorer reveal', run: () => void desktop!.revealFile(note.path) }] : []),
      { id: 'closeTab', label: 'Close this tab', icon: i(X), run: () => window.dispatchEvent(new CustomEvent('margin:action', { detail: 'closeTab' })) },
      { id: 'pin', label: note.pinned ? 'Unpin this note' : 'Pin this note', icon: i(Pin), run: () => updateNote(note.id, { pinned: !note.pinned }) },
      { id: 'history', label: 'Version history', icon: i(History), hint: `${ALT}V`, keywords: 'restore undo', run: () => ui({ historyFor: note.id }) },
      { id: 'move', label: 'Move to notebook…', icon: i(FolderInput), hint: `${ALT}M`, keywords: 'folder', run: () => ui({ palette: { mode: 'move', noteId: note.id } }) },
      { id: 'exmd', label: 'Export as Markdown', icon: i(Download), run: () => exportMarkdown(note) },
      { id: 'exhtml', label: 'Export as HTML', icon: i(Download), keywords: 'web page', run: () => exportHtml(note) },
      { id: 'expdf', label: 'Export as PDF', icon: i(Download), keywords: 'print', run: () => exportPdf(note) },
      { id: 'exdoc', label: 'Export as Word / Google Docs file', icon: i(Download), keywords: 'docx gdoc', run: () => exportWord(note) },
      { id: 'delete', label: 'Delete this note', icon: i(Trash2), keywords: 'trash remove move to trash', run: () => deleteNote(note.id) },
    )
  }
  list.push(
    { id: 'width', label: 'Page width…', icon: i(PanelRight), keywords: 'line length characters wide narrow', run: () => void askPageWidth() },
    { id: 'sidebar', label: 'Toggle sidebar', icon: i(PanelLeft), hint: `${MOD}\\`, run: () => setPref('sidebar', !useStore.getState().sidebar) },
    { id: 'pane', label: 'Toggle backlinks pane', icon: i(PanelRight), hint: `${MOD}.`, keywords: 'outline', run: () => setPref('pane', !useStore.getState().pane) },
    { id: 'light', label: 'Theme: Light', icon: i(Sun), keywords: 'appearance', run: () => setPref('theme', 'light') },
    { id: 'dark', label: 'Theme: Dark', icon: i(Moon), keywords: 'appearance night', run: () => setPref('theme', 'dark') },
    { id: 'system', label: 'Theme: Match system', icon: i(SunMoon), keywords: 'appearance auto', run: () => setPref('theme', 'system') },
    { id: 'colorTheme', label: 'Choose a colour theme…', icon: i(Palette), keywords: 'bear theme colours colors appearance dark light gallery', run: () => ui({ themeGallery: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light' }) },
    { id: 'prefs', label: 'Settings', icon: i(Settings2), hint: `${MOD},`, keywords: 'preferences options configure font accent', run: () => ui({ prefs: true }) },
    { id: 'import', label: 'Import from Obsidian…', icon: i(Download), keywords: 'migrate vault', run: () => void importFromObsidian() },
    { id: 'help', label: 'Keyboard shortcuts', icon: i(Keyboard), hint: '?', run: () => ui({ help: true }) },
    { id: 'userGuide', label: 'Help: User guide', icon: i(BookOpen), keywords: 'manual documentation docs how to', run: () => openGuide('user-guide') },
    { id: 'operationsGuide', label: 'Help: Theory of operations (daily, weekly and monthly routine)', icon: i(BookOpen), keywords: 'workflow routine how to use morning meeting week month habits', run: () => openGuide('operations') },
    { id: 'triageGuide', label: 'Help: Triage guide', icon: i(BookOpen), keywords: 'triage suggestions workstream rules move documentation docs how to', run: () => openGuide('triage') },
    { id: 'designGuide', label: 'Help: Design guide', icon: i(Workflow), keywords: 'architecture documentation docs development', run: () => openGuide('design') },
  )
  // Show each command's current shortcut, which may have been changed in settings.
  return list.map((c) => ({ ...c, hint: hint(c.id) || (c.id === 'help' ? '?' : undefined) }))
}

/** Everything shown in the shortcut list: the customisable ones with their current keys, then the fixed ones. */
export function shortcutGroups(): [string, [string, string][]][] {
  const groups = new Map<string, [string, string][]>()
  for (const def of SHORTCUT_DEFS) {
    const keys = hint(def.id)
    if (keys) groups.set(def.group, [...(groups.get(def.group) || []), [keys, def.label]])
  }
  groups.get('Navigate')?.push([`${ALT}1–9`, 'Jump to tab'])
  groups.get('App')?.push(['?', 'Keyboard shortcuts'])
  return [...groups.entries(), ...FIXED_SHORTCUTS]
}

/** Built into the editor and the canvas; these cannot be changed. */
export const FIXED_SHORTCUTS: [string, [string, string][]][] = [
  [
    'Editing',
    [
      ['/', 'Slash commands: headings, lists, tables, dates, templates'],
      ['[[', 'Link to a note'],
      ['Paste a web address', 'Over selected words: makes them a link to it'],
      ['P1  >fri  @due(fri)', 'On a task: priority, planned day, due date'],
      [`${MOD}B  ${MOD}I`, 'Bold / italic'],
      [`${MOD}⇧K`, 'Wrap selection in a note link'],
      [`${MOD}F`, 'Find and replace'],
      ['⌃A', 'Start of text, then start of line (Mac)'],
      [`${MOD}Z  ${MOD}⇧Z`, 'Undo / redo'],
      ['Tab  ⇧Tab', 'Nest / un-nest a list item, or indent'],
      [`${ALT}↑  ${ALT}↓`, 'Move a line, or a list item with its sub-items'],
      [`${MOD}+click`, 'Follow a link while writing'],
    ],
  ],
  [
    'Canvas',
    [
      ['Double-click', 'New card, or edit a card'],
      ['N', 'New card'],
      ['Enter / Esc', 'Edit / finish editing'],
      ['⌫', 'Delete selection'],
      ['Scroll', 'Pan'],
      [`${MOD}+scroll`, 'Zoom'],
    ],
  ],
  [
    'Triage',
    [
      ['↑ ↓ / J K', 'Move between tasks'],
      ['↵', 'Show or hide details'],
      ['Space / X', 'Complete, or reopen'],
      ['C', 'Drop, or reopen a dropped task'],
      ['S / D', 'When / due date'],
      ['M', 'Move to the note its rules name (or pick one)'],
      ['⇧M', 'Move to a note you pick'],
      ['A', 'Move every open task of its category'],
      ['O', 'Open its first link'],
      ['N', 'Show it in the triage note, on the right (which then follows ↑ ↓)'],
      ['/', 'Narrow down'],
    ],
  ],
]
