import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { AlignLeft, Archive, Bell, BookmarkPlus, Box, CalendarClock, CalendarDays, Check, ChevronDown, ChevronRight, FileText, Flag, FolderInput, ListChecks, ListTree, MoreHorizontal, Repeat, Search, SquareCheck, SquareX, Star, Target, Users, CalendarPlus } from 'lucide-react'
import type { Note } from '../types'
import { currentNote, deleteTaskView, go, openDatePicker, openFromClick, openMenu, openNoteAt, openSideAt, renameTaskView, rescheduleTasks, saveTaskView, ensureInboxNote, inboxNotebook, moveTasksToNote, ui, updateTask, updateTaskView, useHiddenTaskNotes, usePageWidthStyle, useStore, type MenuItem } from '../store'
import { hint } from '../shortcuts'
import { archiveEverywhere } from '../archive'
import { toggleFocus } from '../focus'
import { pickDayFor, startTaskDrag } from '../taskDrag'
import { FocusStrip } from './FocusStrip'
import { focusKey, focusTasks, isFocus, taskKey } from '../lib/focus'
import { renderInline, renderMarkdown } from '../lib/markdown'
import { PRIORITIES, TASK_FILTERS, TASK_LINE, TASK_SOURCES, allTasks, byUrgency, isCarried, isOn, isOverdue, isToday, nextDate, priorityLabel, projectsOf, sameNotebook, selectTasks, shortDate, weekRange, withDetails, within, type ProjectFolders, type Task, type TaskFilter, type TaskGroup, type TaskSource, type TaskView } from '../lib/tasks'
import { addDays, cx, displayTitle, firstWeekday, local, today, tagStyle } from '../lib/util'

export const weekStartOf = (setting: string) => (setting === 'sunday' ? 0 : setting === 'monday' ? 1 : firstWeekday())

const GROUPS: [TaskGroup, string][] = [
  ['date', 'Date'],
  ['note', 'Project'],
  ['priority', 'Priority'],
  ['none', 'None'],
]

/** Keys for the lists: 1 to 6 are the Things lists in order, then Overdue, This week, No date, and 0 for All open. */
const LIST_KEYS: Record<string, TaskFilter> = { '1': 'inbox', '2': 'today', '3': 'upcoming', '4': 'anytime', '5': 'someday', '6': 'done', '7': 'overdue', '8': 'week', '9': 'undated', '0': 'open' }
const keyOf = (f: TaskFilter) => Object.keys(LIST_KEYS).find((k) => LIST_KEYS[k] === f)

/** Choose a note to move a task into, as Things moves a to-do into a project. */
const moveToNote = (task: Task) => ui({ palette: { mode: 'moveTask', task } })

/** Open the calendar for a task's due date or planned day, under the element given. The planned day can also be Someday. */
function pickDate(anchor: Element, task: Task, field: 'due' | 'scheduled') {
  const planning = field === 'scheduled'
  openDatePicker({ currentTarget: anchor }, {
    title: planning ? 'When' : 'Due date',
    value: task[field],
    removeLabel: !planning ? 'Remove due date' : task.someday ? 'Take out of Someday' : 'Remove planned day',
    someday: planning ? (task.someday ? 'on' : 'off') : undefined,
    onPick: (date) => updateTask(task, { raw: withDetails(task.raw, planning && date === 'someday' ? { someday: true } : { [field]: date }) }),
  })
}

/**
 * The right-click menu of a task in the Tasks view, tasks blocks and the panel under daily notes: everything the
 * row's buttons and keys do, with the keys shown. Margin draws it itself, so it is the same in the browser.
 */
function taskMenu(task: Task, row: Element): MenuItem[] {
  const now = today()
  return [
    task.cancelled
      ? { label: 'Reopen task', hint: 'C', icon: <SquareX size={14} />, onSelect: () => updateTask(task, { cancelled: false }) }
      : { label: task.done ? 'Mark as not done' : 'Mark as done', hint: 'Space', icon: <SquareCheck size={14} />, onSelect: () => updateTask(task, { done: !task.done }) },
    ...(task.cancelled ? [] : [{ label: 'Cancel task', hint: 'C', icon: <SquareX size={14} />, onSelect: () => updateTask(task, { cancelled: true }) }]),
    { separator: true },
    { label: 'Move to today', hint: 'T', icon: <Star size={14} />, onSelect: () => updateTask(task, { raw: withDetails(task.raw, { scheduled: now }) }) },
    { label: 'When…', hint: 'S', icon: <CalendarClock size={14} />, onSelect: () => pickDate(row, task, 'scheduled') },
    { label: 'Due date…', hint: 'D', icon: <CalendarDays size={14} />, onSelect: () => pickDate(row, task, 'due') },
    { label: 'Move to another note…', hint: 'M', icon: <FolderInput size={14} />, onSelect: () => moveToNote(task) },
    ...(task.done ? [] : [{ label: "Move to a day's note…", hint: '⇧S', icon: <CalendarPlus size={14} />, onSelect: () => pickDayFor({ currentTarget: row }, task) }]),
    ...(focusKey(useStore.getState().settings.focusTag) && !task.done
      ? [{ label: isFocus(task, focusKey(useStore.getState().settings.focusTag)) ? 'Remove from focus' : 'Make it a focus task', hint: 'F', icon: <Target size={14} />, onSelect: () => toggleFocus(task) }]
      : []),
    { separator: true },
    ...priorityMenu(task),
    { separator: true },
    { label: 'Open in its note', hint: '↵', icon: <FileText size={14} />, onSelect: () => openNoteAt(task.noteId, task.raw, [], true) },
    { label: 'Open to the side', hint: '⇧↵', onSelect: () => openSideAt(task.noteId, task.raw, true) },
  ]
}

const priorityMenu = (task: Task): MenuItem[] =>
  [3, 2, 1, 0].map((p) => ({ label: p ? `${priorityLabel(p)}  ${PRIORITIES[p]}` : 'No priority', checked: task.priority === p, onSelect: () => updateTask(task, { raw: withDetails(task.raw, { priority: p }) }) }))

/** How many rows of a list are drawn at first, and how many more at each step after (see `drawn`). */
const FIRST_ROWS = 80
const MORE_ROWS = 200

/** A note's lines, split once per version of the note (a note is a new object whenever it changes). */
const noteLines = new WeakMap<Note, string[]>()
function linesOf(note: Note): string[] {
  let lines = noteLines.get(note)
  if (!lines) noteLines.set(note, (lines = note.content.split('\n')))
  return lines
}

/**
 * A task's notes: the lines indented under it in its note, up to the first blank or less indented line, with the
 * common indent taken off. Tasks among them are left out, as they are listed on their own. Read from the note
 * each time, so they are whatever the note says now; nothing is stored apart from it.
 */
export function taskNotes(note: Note | undefined, task: Task): string {
  if (!note) return ''
  const lines = linesOf(note)
  const indentOf = (l: string) => /^\s*/.exec(l)![0].length
  const own = indentOf(lines[task.line] ?? '')
  const out: string[] = []
  for (let i = task.line + 1; i < lines.length && lines[i].trim() && indentOf(lines[i]) > own; i++) if (!TASK_LINE.test(lines[i])) out.push(lines[i])
  const cut = Math.min(...out.map(indentOf))
  return out.map((l) => l.slice(cut)).join('\n')
}

/**
 * The program that writes tasks puts " - " between a task's words and where it came from ("… Backfills - [chat](…)").
 * The link is drawn as a pill, which is separation enough, so the hyphen before a pill is not drawn. Only in the row:
 * the note's text and the task's own text are as written. A hyphen before anything else stays.
 */
export const withoutPillHyphen = (html: string) => html.replace(/\s+[-–—]\s+(?=<a\s(?![^>]*\bclass="[^"]*\b(?:wikilink|hashtag|shortlink)\b))/g, ' ')

/**
 * One task with its details. Used in the Tasks view and under daily notes. `star` marks a task that is also in
 * Today, as Things does in Anytime and in its projects.
 */
export function TaskRow({ task, note, showNote = true, active = false, star = false, onHover, notesOpen, onToggleNotes }: { task: Task; note: Note; showNote?: boolean; active?: boolean; star?: boolean; onHover?: () => void; notesOpen?: boolean; onToggleNotes?: () => void }) {
  const now = today()
  const html = useMemo(() => withoutPillHyphen(renderInline(task.text)), [task.text])
  // The lines under the task, shown on request. The Tasks view keeps which are open (so N works); elsewhere the row does.
  const notes = useMemo(() => taskNotes(note, task), [note, task])
  const [ownOpen, setOwnOpen] = useState(false)
  const showNotes = !!notes && (notesOpen ?? ownOpen)
  const toggleNotes = onToggleNotes ?? (() => setOwnOpen((o) => !o))
  const notesHtml = useMemo(() => (showNotes ? renderMarkdown(notes) : ''), [showNotes, notes])
  const open = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a')) return
    // Land with the cursor at the end of the task, not with the line selected, so a stray key cannot wipe it.
    if (e.metaKey || e.altKey || e.ctrlKey) openSideAt(note.id, task.raw, true)
    else openNoteAt(note.id, task.raw, [], true)
  }
  const late = (d?: string) => !task.done && !!d && d < now
  return (
    <div
      className={cx('task', task.done && 'done', task.cancelled && 'cancelled', `pri-${task.priority}`, active && 'active')}
      draggable={!task.done}
      onDragStart={(e) => startTaskDrag(e, task)}
      onMouseMove={onHover}
      onContextMenu={(e) => (onHover?.(), openMenu(e, taskMenu(task, e.currentTarget)))}
    >
      <input type="checkbox" className={task.cancelled ? 'box-cancelled' : undefined} checked={task.done} title={task.cancelled ? 'Cancelled. Click to reopen.' : task.done ? 'Mark as not done' : 'Mark as done'} onChange={() => updateTask(task, { done: !task.done })} />
      <div className="task-main" onClick={open} title="Open in its note">
        <span className="task-text">
          {star && <Star size={13} fill="currentColor" className="task-star" aria-label="In Today" />}
          {task.priority > 0 && <b className="task-pri">{priorityLabel(task.priority)}</b>}
          <span className={notes ? 'has-notes-btn' : undefined} dangerouslySetInnerHTML={{ __html: html }} />
          {notes && (
            <button
              className={cx('task-notes-btn', showNotes && 'open')}
              title={`${showNotes ? 'Hide' : 'Show'} notes  N\n\n${notes.length > 300 ? notes.slice(0, 300) + '…' : notes}`}
              aria-expanded={showNotes}
              onClick={(e) => (e.stopPropagation(), toggleNotes())}
            >
              <AlignLeft size={13} />
            </button>
          )}
        </span>
        <span className="task-meta">
          {task.cancelled ? (
            <span className="task-chip done-on" title="Cancelled: dropped rather than done">
              <SquareX size={12} /> Cancelled{task.completed ? ` ${shortDate(task.completed)}` : ''}
            </span>
          ) : (
            task.done &&
            task.completed && (
              <span className="task-chip done-on" title="The day it was ticked">
                <Check size={12} /> Done {shortDate(task.completed)}
              </span>
            )
          )}
          {task.scheduled && (
            <button
              className={cx('task-chip', !task.done && task.scheduled <= now && 'now')}
              title={!task.done && task.scheduled < now ? 'Planned for this day, so it has been in Today since. Click to change.' : 'Planned for this day. Click to change.'}
              onClick={(e) => (e.stopPropagation(), pickDate(e.currentTarget, task, 'scheduled'))}
            >
              <CalendarClock size={12} /> {shortDate(task.scheduled)}
            </button>
          )}
          {task.someday && (
            <button className="task-chip someday" title="Someday: kept out of Today, Upcoming and Anytime. Click to change." onClick={(e) => (e.stopPropagation(), pickDate(e.currentTarget, task, 'scheduled'))}>
              <Archive size={12} /> Someday
            </button>
          )}
          {task.due && (
            <button className={cx('task-chip due', late(task.due) && 'late', task.due === now && 'now')} title="Due date. Click to change." onClick={(e) => (e.stopPropagation(), pickDate(e.currentTarget, task, 'due'))}>
              <CalendarDays size={12} /> Due {shortDate(task.due)}
            </button>
          )}
          {task.repeat && !task.done && (
            <span className="task-chip repeat" title={`Repeats: ${task.repeat}. Ticking it adds the next one.`}>
              <Repeat size={12} /> {task.repeat}
            </span>
          )}
          {task.remind && !task.done && (
            <span className={cx('task-chip remind', task.remind.slice(0, 10) === now && 'now')} title="Reminder: a notification at this time while Margin is open">
              <Bell size={12} /> {shortDate(task.remind.slice(0, 10))} {task.remind.slice(11)}
            </span>
          )}
          {showNote && (
            <span className="task-where">
              <FileText size={12} className="task-where-icon" />
              {displayTitle(note)}
              {task.heading && task.heading !== note.title ? ` › ${task.heading}` : ''}
            </span>
          )}
        </span>
        {showNotes && (
          // Reading the notes (or selecting text in them) does not open the note; a link in them opens as usual.
          <div className="task-notes md" onClick={(e) => !(e.target as HTMLElement).closest('a') && e.stopPropagation()} dangerouslySetInnerHTML={{ __html: notesHtml }} />
        )}
      </div>
      <div className="task-actions">
        <button className={cx('icon-btn sm', task.priority > 0 && 'active')} title="Priority" onClick={(e) => openMenu(e, priorityMenu(task))}>
          <Flag size={14} />
        </button>
        <button className={cx('icon-btn sm', (task.scheduled || task.someday) && 'active')} title="When: plan for a day, or Someday" onClick={(e) => (e.stopPropagation(), pickDate(e.currentTarget, task, 'scheduled'))}>
          <CalendarClock size={14} />
        </button>
        <button className={cx('icon-btn sm', task.due && 'active')} title="Due date" onClick={(e) => (e.stopPropagation(), pickDate(e.currentTarget, task, 'due'))}>
          <CalendarDays size={14} />
        </button>
        <button className="icon-btn sm" title="Move to another note (a project)" onClick={(e) => (e.stopPropagation(), moveToNote(task))}>
          <FolderInput size={14} />
        </button>
        <button className={cx('icon-btn sm', task.cancelled && 'active')} title={task.cancelled ? 'Reopen' : 'Cancel: drop it without doing it'} onClick={(e) => (e.stopPropagation(), updateTask(task, { cancelled: !task.cancelled }))}>
          <SquareX size={14} />
        </button>
      </div>
    </div>
  )
}

export function dateBucket(t: Task, now: string, weekEnd: string): [string, string] {
  // The Logbook is grouped by the day each task was done, the latest first.
  if (t.done) return t.completed ? [`0${t.completed.replace(/\d/g, (c) => String(9 - Number(c)))}`, shortDate(t.completed, now)] : ['1', 'Day not recorded']
  if (t.someday && !t.due) return ['6', 'Someday']
  const d = nextDate(t, now)
  if (!d) return ['5', 'No date']
  if (d < now) return ['0', 'Overdue']
  if (d === now) return ['1', 'Today']
  if (d === addDays(now, 1)) return ['2', 'Tomorrow']
  if (d <= weekEnd) return ['3', 'Later this week']
  return ['4', 'Later']
}

interface Group {
  label: string
  tasks: Task[]
  /** The project's note, when grouped by project. */
  noteId?: string
  /** The notebook the project is in. */
  area?: string
  /** Ticked and all tasks in the project, for its progress circle. */
  progress?: [number, number]
  /** The small heading a task sits under inside its group. */
  sub?: (t: Task) => string
  /** The icon before that heading: a heading of the note itself, a meeting, a day, or another note. */
  subIcon?: (t: Task) => React.ReactNode
}

/** A small circle that fills as a project's tasks are ticked, as in Things. */
function Progress({ done, total }: { done: number; total: number }) {
  const share = total ? done / total : 0
  return <span className="task-progress" title={`${done} of ${total} done`} style={{ '--share': `${Math.round(share * 360)}deg` } as React.CSSProperties} />
}

/**
 * Group by project, as in Things: each project note's tasks under its notebook (the area), in the order they are
 * written and under their headings, followed by the tasks from meeting notes (and lines) that link the project.
 * Daily-note tasks that link no project are kept together. The progress circle counts every task listed there.
 */
function projectGroups(shown: Task[], all: Task[], notes: Record<string, Note>, folders: ProjectFolders): [string, Group][] {
  const progress = new Map<string, [number, number]>()
  for (const t of all)
    for (const id of projectsOf(t, notes, folders)) {
      const p = progress.get(id) ?? [0, 0]
      p[1]++
      if (t.done) p[0]++
      progress.set(id, p)
    }
  const map = new Map<string, Group>()
  for (const t of shown)
    for (const id of projectsOf(t, notes, folders)) {
      const home = notes[id]
      if (!home) continue
      const daily = home.type === 'daily'
      const key = daily ? '2' : `1${(home.folder || '').toLowerCase()}\u0000${displayTitle(home).toLowerCase()}\u0000${id}`
      let entry = map.get(key)
      if (!entry) {
        entry = daily ? { label: 'Daily notes', tasks: [] } : { label: displayTitle(home), tasks: [], noteId: id, area: home.folder, progress: progress.get(id) }
        map.set(key, entry)
      }
      entry.tasks.push(t)
    }
  for (const g of map.values()) {
    const own = (t: Task) => t.noteId === g.noteId
    // Its own tasks first, in written order; then the linked ones, latest note first. Daily notes: latest day first.
    const created = (t: Task) => notes[t.noteId]?.created ?? ''
    g.tasks.sort((a, b) =>
      g.noteId
        ? Number(own(b)) - Number(own(a)) || created(b).localeCompare(created(a)) || a.noteId.localeCompare(b.noteId) || a.line - b.line
        : notes[b.noteId].title.localeCompare(notes[a.noteId].title) || a.line - b.line,
    )
    g.sub = (t: Task) => (!g.noteId ? displayTitle(notes[t.noteId]) : own(t) ? t.heading : `From ${displayTitle(notes[t.noteId])}`)
    g.subIcon = (t: Task) => {
      const from = notes[t.noteId]
      if (g.noteId && own(t)) return <ListTree size={14} />
      if (from?.type === 'daily') return <CalendarDays size={14} />
      return from && within(from.folder, folders.meetingsFolder) ? <Users size={14} /> : <FileText size={14} />
    }
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

export function TasksView({ view }: { view?: string }) {
  const notes = useStore((s) => s.notes)
  const settings = useStore((s) => s.settings)
  const pageWidth = usePageWidthStyle()
  // The address decides the list: a built-in one ("today"), or a saved filter ("s:<id>").
  const saved = view?.startsWith('s:') ? settings.taskViews.find((v) => `s:${v.id}` === view) : undefined
  const builtIn = TASK_FILTERS.find(([f]) => f === view)?.[0]
  const [filter, setFilter] = useState<TaskFilter>(saved?.filter ?? builtIn ?? 'open')
  const [group, setGroup] = useState<TaskGroup>(() => saved?.group ?? local.get<TaskGroup>('taskGroup', 'date'))
  const [source, setSource] = useState<TaskSource>(() => saved?.source ?? local.get<TaskSource>('taskSource', 'all'))
  const [query, setQuery] = useState(saved?.query ?? '')
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  /** True while the highlighted row is being moved by keys, so it is scrolled into view; a mouse hover must not scroll. */
  const keyboard = useRef(false)
  const weekStart = weekStartOf(settings.weekStart)
  const now = today()

  const wasSaved = useRef(!!saved)
  useEffect(() => root.current?.focus(), [])
  // After a menu or the calendar closes, the keyboard goes back to the list.
  const overlay = useStore((s) => !!(s.menu || s.datePick || s.asking || s.palette))
  useEffect(() => {
    if (!overlay && (document.activeElement === document.body || !document.activeElement)) root.current?.focus()
  }, [overlay])
  // Moving between lists from the sidebar.
  useEffect(() => {
    const next = view?.startsWith('s:') ? useStore.getState().settings.taskViews.find((v) => `s:${v.id}` === view) : undefined
    if (next) {
      setFilter(next.filter)
      setQuery(next.query)
      setGroup(next.group)
      setSource(next.source)
    } else {
      setFilter(TASK_FILTERS.find(([f]) => f === view)?.[0] ?? 'open')
      // Coming out of a saved filter: drop its narrowing and go back to the usual settings.
      if (wasSaved.current) {
        setQuery('')
        setGroup(local.get<TaskGroup>('taskGroup', 'date'))
        setSource(local.get<TaskSource>('taskSource', 'all'))
      }
    }
    wasSaved.current = !!next
    setClosed({})
  }, [view])

  const hidden = useHiddenTaskNotes()
  const tasks = useMemo(() => allTasks(notes, settings.templatesFolder, settings.inboxFolder, hidden), [notes, settings.templatesFolder, settings.inboxFolder, hidden])
  const counts = useMemo(
    () => Object.fromEntries(TASK_FILTERS.map(([f]) => [f, selectTasks(tasks, notes, { filter: f, query: '', source }, weekStart, now).length])),
    [tasks, notes, source, weekStart, now],
  )
  const shown = useMemo(() => selectTasks(tasks, notes, { filter, query, source }, weekStart, now), [tasks, notes, filter, query, source, weekStart, now])
  // The whole list before any typed words narrow it, for its tags; with none typed, that is the list shown.
  const narrowed = !!query.trim()
  const whole = useMemo(() => (narrowed ? selectTasks(tasks, notes, { filter, query: '', source }, weekStart, now) : null), [narrowed, tasks, notes, filter, source, weekStart, now])
  const tags = useMemo(() => {
    const count = new Map<string, number>()
    for (const t of whole ?? shown) for (const tag of t.tags) count.set(tag, (count.get(tag) || 0) + 1)
    return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
  }, [whole, shown])

  const groups = useMemo(() => {
    if (group === 'note') return projectGroups(shown, tasks, notes, settings)
    const weekEnd = weekRange(now, weekStart)[1]
    const map = new Map<string, Group>()
    for (const t of shown) {
      const [key, label] =
        group === 'date' ? dateBucket(t, now, weekEnd)
        : group === 'priority' ? [String(3 - t.priority), t.priority ? `${priorityLabel(t.priority)} · ${PRIORITIES[t.priority]} priority` : 'No priority']
        : ['', '']
      const entry = map.get(key) ?? { label, tasks: [] }
      entry.tasks.push(t)
      map.set(key, entry)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [shown, group, notes, now, weekStart, tasks, settings])

  // The tasks in the order they are drawn, for moving through them with the keyboard. A task can be listed
  // under two projects, so a row is known by its place, counted from the start of its group.
  const rows = useMemo(() => groups.flatMap(([key, g]) => (closed[key] ? [] : g.tasks)), [groups, closed])
  const starts = useMemo(() => {
    let n = 0
    return groups.map(([key, g]) => {
      const start = n
      if (!closed[key]) n += g.tasks.length
      return start
    })
  }, [groups, closed])
  const [active, setActive] = useState(0)
  const at = Math.min(active, rows.length - 1)
  // A long list is drawn a part at a time: enough rows for the screen at once, the rest straight after in steps
  // that leave the page free between them, so switching to a list of thousands shows it at once. Each list starts
  // again from the first part; the keyboard moving past the drawn rows draws them all.
  const listKey = `${view}|${filter}|${query}|${source}|${group}`
  const [drawnFor, setDrawnFor] = useState(listKey)
  const [limit, setLimit] = useState(FIRST_ROWS)
  if (drawnFor !== listKey) {
    setDrawnFor(listKey)
    setLimit(FIRST_ROWS)
  }
  const drawn = at >= limit ? rows.length : limit
  useEffect(() => {
    if (drawn >= rows.length) return
    // After the part already drawn is on the screen: the next frame, then the next task. A hidden window gets no
    // frames, so a timer does it there.
    let started = false
    const more = () => {
      if (started) return
      started = true
      setLimit((l) => Math.max(l, drawn) + MORE_ROWS)
    }
    let soon: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => (soon = setTimeout(more, 0)))
    const fallback = setTimeout(more, 100)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(soon)
      clearTimeout(fallback)
    }
  }, [drawn, rows.length])
  // Tasks whose notes are showing, by note and line.
  const [openNotes, setOpenNotes] = useState<Set<string>>(() => new Set())
  const notesKey = (t: Task) => `${t.noteId}:${t.line}`
  const toggleNotes = (t: Task) =>
    setOpenNotes((s) => {
      const next = new Set(s)
      if (!next.delete(notesKey(t))) next.add(notesKey(t))
      return next
    })
  useEffect(() => setActive(0), [filter, query, source, group, view])
  useEffect(() => {
    if (keyboard.current) root.current?.querySelector('.task.active')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  // Inside a saved filter the lists adjust it; otherwise each list has its own address, so Back works.
  const pick = (f: TaskFilter) => (saved ? setFilter(f) : go({ name: 'tasks', view: f === 'open' ? undefined : f }))
  const current: TaskView = { filter, query: query.trim(), source, group }
  const changed = !!saved && (saved.filter !== filter || saved.query !== query.trim() || saved.source !== source || saved.group !== group)
  const late = shown.filter((t) => isOverdue(t, now))
  // Open tasks in the Inbox notebook's other notes, such as a Tasks note from before there was one Inbox note.
  const strays = useMemo(
    () => (filter === 'inbox' ? tasks.filter((t) => !t.done && !t.inInbox && notes[t.noteId] && notes[t.noteId].type !== 'scratch' && sameNotebook(notes[t.noteId].folder, settings.inboxFolder)) : []),
    [filter, tasks, notes, settings.inboxFolder],
  )
  const moveStrays = async () => {
    const inbox = await ensureInboxNote()
    if (inbox) moveTasksToNote(strays, inbox.id)
  }
  const moveLate = (e: React.MouseEvent) =>
    openDatePicker(e, { title: `Move ${late.length} overdue task${late.length === 1 ? '' : 's'} to`, value: now, onPick: (date) => date && rescheduleTasks(late, date) })
  const hasTag = (tag: string) => query.toLowerCase().split(/\s+/).includes('#' + tag.toLowerCase())
  const toggleTag = (tag: string) =>
    setQuery((q) => (hasTag(tag) ? q.split(/\s+/).filter((w) => w.toLowerCase() !== '#' + tag.toLowerCase()).join(' ') : `${q.trim()} #${tag}`.trim()))
  const listInfo = TASK_FILTERS.find(([f]) => f === filter)
  return (
    <div
      className="page"
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        const typing = e.target instanceof HTMLInputElement && e.target.type !== 'checkbox'
        const plain = !e.metaKey && !e.ctrlKey && !e.altKey
        const task = rows[at]
        const rowEl = () => root.current?.querySelector('.task.active') ?? root.current!
        const move = (to: number) => {
          e.preventDefault()
          keyboard.current = true
          setActive(Math.max(0, Math.min(rows.length - 1, to)))
        }
        if (typing) {
          if (e.key === 'Escape') (setQuery(''), root.current?.focus())
          // Down or Enter leaves the box for the list, keeping what was typed.
          else if (e.key === 'ArrowDown' || e.key === 'Enter') (e.preventDefault(), root.current?.focus(), (keyboard.current = true), setActive(0))
          return
        }
        // A focused button or checkbox handles Enter and Space itself.
        if ((e.target as HTMLElement).closest('button, a, select, input') && (e.key === 'Enter' || e.key === ' ')) return
        if (!plain) return
        if (e.key === '/') (e.preventDefault(), input.current?.focus())
        else if (LIST_KEYS[e.key]) pick(LIST_KEYS[e.key])
        else if (e.key === 'ArrowDown' || e.key === 'j') move(at + 1)
        else if (e.key === 'ArrowUp' || e.key === 'k') move(at - 1)
        else if (e.key === 'Home') move(0)
        else if (e.key === 'End') move(rows.length - 1)
        else if (!task) return
        else if (e.key === ' ' || e.key === 'x') (e.preventDefault(), updateTask(task, { done: !task.done }))
        else if (e.key === 'Enter') (e.preventDefault(), e.shiftKey ? openSideAt(task.noteId, task.raw, true) : openNoteAt(task.noteId, task.raw, [], true))
        else if (e.key === 't') (e.preventDefault(), updateTask(task, { raw: withDetails(task.raw, { scheduled: now }) }))
        else if (e.key === 'd') (e.preventDefault(), pickDate(rowEl(), task, 'due'))
        else if (e.key === 'S' && !task.done) (e.preventDefault(), pickDayFor({ currentTarget: rowEl() }, task))
        else if (e.key === 's') (e.preventDefault(), pickDate(rowEl(), task, 'scheduled'))
        else if (e.key === 'm') (e.preventDefault(), moveToNote(task))
        else if (e.key === 'c') (e.preventDefault(), updateTask(task, { cancelled: !task.cancelled }))
        else if (e.key === 'f' && !task.done) (e.preventDefault(), toggleFocus(task))
        else if (e.key === 'n' && taskNotes(notes[task.noteId], task)) (e.preventDefault(), toggleNotes(task))
        else if (e.key === 'p') (e.preventDefault(), openMenu({ currentTarget: rowEl(), clientX: 0, clientY: 0, type: 'key', preventDefault() {} }, priorityMenu(task)))
      }}
    >
      <div className="page-inner list tasks" style={pageWidth}>
        <header className="list-head">
          <span className="list-icon">
            <ListChecks size={20} />
          </span>
          <div className="list-title">
            {/* The list's own name (Anytime, Today…), as Things heads each list; a saved filter shows its name. */}
            <h1>{saved ? saved.name : (listInfo?.[1] ?? 'Tasks')}</h1>
            <p>
              {saved
                ? `Saved filter · ${shown.length} task${shown.length === 1 ? '' : 's'}`
                : filter === 'inbox'
                  ? `Tasks in the Inbox note (${inboxNotebook()} › Inbox) with no day yet · tasks with a day are in Today or Upcoming`
                  : `${shown.length} task${shown.length === 1 ? '' : 's'}${listInfo ? ` · ${listInfo[2]}` : ''}`}
            </p>
          </div>
          {saved ? (
            <>
              {changed && (
                <button className="btn primary" title="Keep the changes you made to this filter" onClick={() => updateTaskView(saved.id, current)}>
                  Update filter
                </button>
              )}
              <button
                className="btn"
                onClick={(e) =>
                  openMenu(e, [
                    { label: 'Rename…', onSelect: () => void renameTaskView(saved.id) },
                    { label: 'Save as a new filter…', onSelect: () => void saveTaskView(current) },
                    { separator: true },
                    { label: 'Delete this filter', danger: true, onSelect: () => deleteTaskView(saved.id) },
                  ])
                }
              >
                <MoreHorizontal size={15} />
              </button>
            </>
          ) : (
            <button className="btn" title="Keep this list, its narrowing and grouping in the sidebar" onClick={() => void saveTaskView(current)}>
              <BookmarkPlus size={15} /> Save filter
            </button>
          )}
        </header>

        <div className="task-filters">
          {TASK_FILTERS.map(([f, label, title], i) => (
            <button key={f} className={cx('chip', filter === f && 'active', f === 'overdue' && counts.overdue > 0 && 'warn', i === 6 && 'after-gap')} title={keyOf(f) ? `${title}  (${keyOf(f)})` : title} onClick={() => pick(f)}>
              {label} {f !== 'done' && <span className="count">{counts[f]}</span>}
            </button>
          ))}
        </div>

        <div className="list-tools">
          <label className="filter">
            <Search size={15} />
            <input ref={input} value={query} placeholder="Narrow down: words, #tag, p1 for priority…  /" onChange={(e) => setQuery(e.target.value)} />
          </label>
          <span className="tools-label">From</span>
          <div className="seg sm">
            {TASK_SOURCES.map(([v, label, title]) => (
              <button key={v} className={cx(source === v && 'on')} title={title} onClick={() => (setSource(v), saved || local.set('taskSource', v))}>
                {label}
              </button>
            ))}
          </div>
          <span className="tools-label">Group by</span>
          <div className="seg sm">
            {GROUPS.map(([g, label]) => (
              <button key={g} className={cx(group === g && 'on')} onClick={() => (setGroup(g), saved || local.set('taskGroup', g))}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {tags.length > 0 && (
          <div className="subfolders">
            {tags.map(([tag, n]) => (
              <button key={tag} className={cx('chip tag', hasTag(tag) && 'active')} style={tagStyle(tag)} onClick={() => toggleTag(tag)}>
                #{tag} <span className="count">{n}</span>
              </button>
            ))}
          </div>
        )}

        {filter === 'today' && !saved && <FocusStrip />}

        {filter === 'inbox' && strays.length > 0 && (
          <div className="task-bulk">
            <span>
              {strays.length} open task{strays.length === 1 ? ' is' : 's are'} in other notes of the {inboxNotebook()} notebook ({[...new Set(strays.map((t) => displayTitle(notes[t.noteId])))].join(', ')}). Only the Inbox note is the Inbox.
            </span>
            <button className="btn sm" title="Move them to the end of the Inbox note, with Undo" onClick={() => void moveStrays()}>
              <FolderInput size={13} /> Move them into Inbox
            </button>
          </div>
        )}
        {filter === 'done' && (
          <div className="task-bulk quiet">
            <span>Ticked tasks stay in their notes. Archiving moves them to an Archive section at the end of each note, out of the way; they stay listed here.</span>
            <button className="btn sm" title={`Tasks ticked at least ${settings.archiveAfterDays ?? 7} days ago, in every note but daily notes and templates. Asks first, with Undo.`} onClick={() => void archiveEverywhere()}>
              <Archive size={13} /> Archive done tasks…
            </button>
          </div>
        )}
        {late.length > 0 && group !== 'date' && (
          <div className="task-bulk">
            <span>
              {late.length} overdue in this list
            </span>
            <button className="btn sm" title="Choose one day for all of them" onClick={moveLate}>
              <CalendarClock size={13} /> Move all…
            </button>
          </div>
        )}

        <div className="task-groups">
          {shown.length === 0 && (
            <p className="list-empty">
              {query.trim()
                ? `No task here matches “${query.trim()}”.`
                : filter === 'open'
                  ? 'No open tasks. Write “- [ ] something” in any note and it shows up here.'
                  : filter === 'inbox'
                    ? `The Inbox is empty. Tasks captured with Quick task (${hint('captureTask')}), or written in the Inbox note, wait here until you give them a day or move them into a note.`
                    : 'Nothing in this list.'}
            </p>
          )}
          {groups.map(([key, g], gi) => {
            if (starts[gi] >= drawn && gi > 0) return null
            const isClosed = closed[key]
            // Grouped by project, as in Things: each notebook (the area) as a heading over its projects.
            const byProject = group === 'note'
            const area = byProject && g.noteId ? g.area || '' : ''
            const newArea = !!area && (gi === 0 || groups[gi - 1][1].area !== g.area)
            return (
              <section key={key} className={cx('task-group', g.label === 'Overdue' && 'late', byProject && 'project')}>
                {newArea && (
                  <h3 className="task-area-head">
                    <Box size={16} /> {area.split('/').pop()}
                  </h3>
                )}
                {g.label && (
                  <header>
                    <button className={cx('task-group-head', byProject && 'project-head')} onClick={() => setClosed({ ...closed, [key]: !isClosed })}>
                      {isClosed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      {g.progress ? <Progress done={g.progress[0]} total={g.progress[1]} /> : byProject && <CalendarDays size={16} className="project-icon" />}
                      {g.label}
                      <span className="count">{g.tasks.length}</span>
                    </button>
                    {g.label === 'Overdue' && late.length > 0 && (
                      <button className="btn ghost sm" title="Choose one day for all of these" onClick={moveLate}>
                        <CalendarClock size={13} /> Move all…
                      </button>
                    )}
                    {g.noteId && (
                      <button className="btn ghost sm" onClick={(e) => openFromClick(e, g.noteId!)}>
                        Open note
                      </button>
                    )}
                  </header>
                )}
                {!isClosed &&
                  g.tasks.map((t, n) => {
                    const i = starts[gi] + n
                    if (i >= drawn) return null
                    const sub = g.sub?.(t)
                    return (
                      notes[t.noteId] && (
                        <Fragment key={`${t.noteId}:${t.line}`}>
                          {sub && sub !== g.label && (n === 0 || sub !== g.sub!(g.tasks[n - 1])) && <h5 className="task-subhead">{g.subIcon?.(t)}{sub}</h5>}
                          <TaskRow task={t} note={notes[t.noteId]} showNote={group !== 'note'} star={filter !== 'today' && filter !== 'overdue' && isToday(t, now)} active={i === at} onHover={() => ((keyboard.current = false), i !== at && setActive(i))} notesOpen={openNotes.has(notesKey(t))} onToggleNotes={() => toggleNotes(t)} />
                        </Fragment>
                      )
                    )
                  })}
              </section>
            )
          })}
        </div>
        {rows.length > 0 && (
          <p className="tasks-keys">
            <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Space</kbd> tick · <kbd>↵</kbd> open · <kbd>T</kbd> today · <kbd>D</kbd> due · <kbd>S</kbd> when · <kbd>P</kbd> priority · <kbd>M</kbd> move to note · <kbd>F</kbd> focus · <kbd>C</kbd> cancel · <kbd>N</kbd> notes · <kbd>/</kbd> narrow down
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * Tasks from other notes that are due or planned for a day, shown with that day's note.
 * Today's also lists what is overdue and what was planned for an earlier day and is still open, as the Today list does.
 */
export function DayTasks({ note, floating = false }: { note: Note; floating?: boolean }) {
  const notes = useStore((s) => s.notes)
  const templatesFolder = useStore((s) => s.settings.templatesFolder)
  const inboxFolder = useStore((s) => s.settings.inboxFolder)
  const hidden = useHiddenTaskNotes()
  const tag = useStore((s) => focusKey(s.settings.focusTag))
  // Over a canvas it starts folded away, so it does not cover the cards.
  const key = floating ? 'dayTasksOpenCanvas' : 'dayTasksOpen'
  const [open, setOpen] = useState(() => local.get(key, !floating))
  const toggle = () => setOpen((o) => (local.set(key, !o), !o))
  // The command (⇧⌘Y) folds or unfolds the panel of the note in front: the active pane's, or the Journal's day.
  useEffect(() => {
    const on = () => currentNote()?.id === note.id && toggle()
    window.addEventListener('margin:dayTasks', on)
    return () => window.removeEventListener('margin:dayTasks', on)
  })
  const date = note.title
  const now = today()
  const { focus, due, late, carried } = useMemo(() => {
    const all = allTasks(notes, templatesFolder, inboxFolder, hidden).filter((t) => t.noteId !== note.id)
    const isNow = date === now
    // Today's note shows the week's focus first; those tasks are not listed again below.
    const focus = isNow ? focusTasks(all, tag).sort(byUrgency) : []
    const inFocus = new Set(focus.map(taskKey))
    const elsewhere = all.filter((t) => !inFocus.has(taskKey(t)))
    return {
      focus,
      due: elsewhere.filter((t) => isOn(t, date)).sort((a, b) => Number(a.done) - Number(b.done) || byUrgency(a, b)),
      late: isNow ? elsewhere.filter((t) => isOverdue(t, now)).sort(byUrgency) : [],
      carried: isNow ? elsewhere.filter((t) => isCarried(t, now) && !isOn(t, now)).sort(byUrgency) : [],
    }
  }, [notes, templatesFolder, inboxFolder, hidden, tag, note.id, date, now])
  if (!focus.length && !due.length && !late.length && !carried.length) return null
  const left = due.filter((t) => !t.done).length
  return (
    <section className="day-tasks">
      <button className="day-tasks-head" onClick={toggle}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <ListChecks size={14} /> Tasks for this day
        <span className="count">
          {focus.length ? `${focus.length} focus · ` : ''}{left} open{late.length ? ` · ${late.length} overdue` : ''}{carried.length ? ` · ${carried.length} from earlier days` : ''}
        </span>
      </button>
      {open && (
        <div className="day-tasks-body">
          {focus.length > 0 && (
            <h4 className="focus" title="The important next actions you chose for the week">
              <Target size={12} /> Focus
            </h4>
          )}
          {focus.map((t) => notes[t.noteId] && <TaskRow key={`${t.noteId}:${t.line}`} task={t} note={notes[t.noteId]} />)}
          {focus.length > 0 && due.length > 0 && <h4 className="carried">For this day</h4>}
          {due.map((t) => notes[t.noteId] && <TaskRow key={`${t.noteId}:${t.line}`} task={t} note={notes[t.noteId]} />)}
          {late.length > 0 && <h4>Overdue</h4>}
          {late.map((t) => notes[t.noteId] && <TaskRow key={`${t.noteId}:${t.line}`} task={t} note={notes[t.noteId]} />)}
          {carried.length > 0 && <h4 className="carried">From earlier days</h4>}
          {carried.map((t) => notes[t.noteId] && <TaskRow key={`${t.noteId}:${t.line}`} task={t} note={notes[t.noteId]} />)}
        </div>
      )}
    </section>
  )
}
