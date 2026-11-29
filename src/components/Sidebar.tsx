import { useMemo, useState } from 'react'
import { listIcon } from './listIcons'
import {
  BookMarked,
  CalendarCheck,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  Home,
  Hourglass,
  Keyboard,
  LayoutTemplate,
  Users,
  User,
  ListChecks,
  BookOpenText,
  Filter,
  LayoutDashboard,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Settings2,
  Sun,
  SunMoon,
  Trash2,
  Zap,
  ListFilter,
} from 'lucide-react'
import {
  createFolder,
  deleteFolder,
  editFolderTags,
  deleteTaskView,
  renameTaskView,
  findDaily,
  go,
  newMeeting,
  newNote,
  newPerson,
  openDaily,
  openFromClick,
  openMenu,
  openNote,
  renameFolder,
  setPref,
  ui,
  updateNote,
  useStore,
  triageNote,
  useHiddenTaskNotes,
} from '../store'
import { noteDropProps } from '../taskDrag'
import type { Route } from '../types'
import { tagCounts } from '../lib/links'
import { TASK_FILTERS, allTasks, isToday, selectTasks, type TaskFilter, type TaskView } from '../lib/tasks'
import { SETTLE_MS, useSettled } from '../useSettled'
import { parseTriage, runTasks } from '../lib/triage'
import { ALT, MOD, cx, displayTitle, firstWeekday, local, today, tagStyle } from '../lib/util'
import { NoteIcon, noteMenu } from './bits'
import { MiniCalendar } from './MiniCalendar'
import logo from '../assets/logo.svg'
import { hint } from '../shortcuts'
import { isToolFolder } from '../lib/taskRows'

interface TreeNode {
  path: string
  name: string
  children: TreeNode[]
}

/**
 * The notebooks of the sidebar. With `hideTools`, a folder whose name starts with an underscore (and everything in it)
 * is left out (`isToolFolder`; Settings → Sidebar). Only this list leaves them out; their notes are in All notes,
 * search, links and the task lists as before.
 */
function buildTree(folders: string[], hideTools: boolean): TreeNode[] {
  const roots: TreeNode[] = []
  const byPath = new Map<string, TreeNode>()
  for (const path of [...folders].sort((a, b) => a.localeCompare(b))) {
    const parts = path.split('/')
    if (hideTools && isToolFolder(path)) continue
    const node: TreeNode = { path, name: parts[parts.length - 1], children: [] }
    byPath.set(path, node)
    const parent = byPath.get(parts.slice(0, -1).join('/'))
    ;(parent ? parent.children : roots).push(node)
  }
  return roots
}


function NavItem({ icon, label, count, active, hint, onClick }: { icon: React.ReactNode; label: string; count?: number; active?: boolean; hint?: string; onClick: () => void }) {
  return (
    <button className={cx('nav-item', active && 'active')} data-nav={label.toLowerCase().replace(/\s+/g, '-')} onClick={onClick} title={hint}>
      <span className="nav-icon">{icon}</span>
      <span className="nav-label">{label}</span>
      {count !== undefined && count > 0 && <span className="count">{count}</span>}
    </button>
  )
}

export function Sidebar() {
  const notes = useStore((s) => s.notes)
  const folders = useStore((s) => s.folders)
  const route = useStore((s) => s.route)
  const showCalendar = useStore((s) => s.settings.sidebarCalendar)
  const hidden = useStore((s) => s.settings.hiddenSections) || []
  const shown = (id: string) => !hidden.includes(id)
  const trashCount = useStore((s) => s.trashCount)
  const [collapsed, setCollapsed] = useState<string[]>(() => local.get('collapsed', []))
  const [allTags, setAllTags] = useState(false)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  // The note a dragged task is held over (pinned and recent notes take tasks).
  const [taskOver, setTaskOver] = useState('')

  const list = useMemo(() => Object.values(notes), [notes])
  const templatesFolder = useStore((s) => s.settings.templatesFolder)
  const triagePath = useStore((s) => s.triage.note)
  const inboxFolder = useStore((s) => s.settings.inboxFolder)
  const hiddenNotes = useHiddenTaskNotes()
  const taskViews = useStore((s) => s.settings.taskViews)
  const weekSetting = useStore((s) => s.settings.weekStart)
  const todayLimit = useStore((s) => s.settings.todayLimit ?? 10)
  const anytimeLimit = useStore((s) => s.settings.anytimeLimit ?? 25)
  const inboxLimit = useStore((s) => s.settings.inboxLimit ?? 10)
  const taskView = route.name === 'tasks' ? route.view : undefined
  // Lists shown under Tasks: the ones from Things, Overdue while anything is, then the filters saved from the Tasks view.
  // Counted again once typing pauses, not on every key (counting goes through every task of every note).
  const counted = useSettled(notes, SETTLE_MS)
  const { dueNow, taskLists } = useMemo(() => {
    const all = allTasks(counted, templatesFolder, inboxFolder, hiddenNotes)
    const weekStart = weekSetting === 'sunday' ? 0 : weekSetting === 'monday' ? 1 : firstWeekday()
    const count = (v: Pick<TaskView, 'filter' | 'query' | 'source'>) => selectTasks(all, counted, v, weekStart).length
    const builtIn = (['inbox', 'today', 'upcoming', 'anytime', 'someday', 'done', 'overdue'] as TaskFilter[])
      .map((f) => {
        const [, label, title] = TASK_FILTERS.find(([x]) => x === f)!
        // The Logbook only grows, so a count beside it says nothing.
        const n = f === 'done' ? 0 : count({ filter: f, query: '', source: 'all' })
        // Today, Anytime and the Inbox warn when they grow past their limits (Settings → General): too much to do
        // today, or a list too long to trust.
        const limit = f === 'today' ? todayLimit : f === 'anytime' ? anytimeLimit : f === 'inbox' ? inboxLimit : 0
        const over = limit > 0 && n > limit
        return { id: f as string, label, title: over ? `${title} More than ${limit}: time to sort it.` : title, count: n, warn: f === 'overdue', over, savedId: undefined as string | undefined }
      })
      .filter((v) => v.id !== 'overdue' || v.count > 0)
    const saved = taskViews.map((v) => ({ id: `s:${v.id}`, label: v.name, title: 'Saved filter. Right-click to rename or delete.', count: count(v), warn: false, over: false, savedId: v.id as string | undefined }))
    // As in Things, the number beside Tasks is what is in Today, which includes anything overdue.
    return { dueNow: all.filter((t) => isToday(t)).length, taskLists: [...builtIn, ...saved] }
  }, [counted, templatesFolder, inboxFolder, taskViews, weekSetting, hiddenNotes, todayLimit, anytimeLimit, inboxLimit])
  // Open suggestions in the newest run of the triage note; null when no triage note is set.
  const triageOpen = useMemo(() => {
    if (!triagePath) return null
    const note = triageNote()
    const run = note ? parseTriage(note.content).runs[0] : undefined
    return run ? runTasks(run).filter((t) => t.state === 'open').length : 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, triagePath])
  const hideTools = useStore((st) => st.settings.hideUnderscoreFolders)
  const tree = useMemo(() => buildTree(folders, hideTools), [folders, hideTools])
  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const n of list) {
      const parts = n.folder ? n.folder.split('/') : []
      for (let i = 1; i <= parts.length; i++) {
        const p = parts.slice(0, i).join('/')
        m.set(p, (m.get(p) || 0) + 1)
      }
    }
    return m
  }, [list])
  const recent = useStore((s) => s.recent)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const folderTags = useStore((s) => s.folderTags)
  // The last five notes opened, newest first.
  const recentNotes = useMemo(() => recent.map((id) => notes[id]).filter(Boolean).slice(0, 5), [recent, notes])
  const pinned = useMemo(() => list.filter((n) => n.pinned).sort((a, b) => a.title.localeCompare(b.title)), [list])
  const tags = tagCounts(notes)
  const todayNote = findDaily(today())
  const is = (name: Route['name']) => route.name === name
  const activeNote = route.name === 'note' ? route.id : ''

  const toggle = (path: string) => {
    const next = collapsed.includes(path) ? collapsed.filter((p) => p !== path) : [...collapsed, path]
    setCollapsed(next)
    local.set('collapsed', next)
  }

  const renderFolder = (node: TreeNode, depth: number): React.ReactNode => {
    const open = !collapsed.includes(node.path)
    const active = route.name === 'folder' && route.path === node.path
    return (
      <div key={node.path}>
        <button
          className={cx('nav-item folder', active && 'active', dropTarget === node.path && 'drop')}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => go({ name: 'folder', path: node.path })}
          onContextMenu={(e) =>
            openMenu(e, [
              { label: 'New note here', icon: <FilePlus2 size={15} />, onSelect: () => newNote('note', { folder: node.path }) },
              { label: 'New notebook inside', icon: <FolderPlus size={15} />, onSelect: () => createFolder(node.path) },
              { label: 'Rename', icon: <Pencil size={15} />, onSelect: () => renameFolder(node.path) },
              { label: folderTags[node.path]?.length ? `Tags: ${folderTags[node.path].map((t) => '#' + t).join(' ')}…` : 'Tags for notes here…', icon: <Hash size={15} />, onSelect: () => void editFolderTags(node.path) },
              { separator: true },
              { label: 'Delete notebook', icon: <Trash2 size={15} />, danger: true, onSelect: () => deleteFolder(node.path) },
            ])
          }
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('text/margin-note')) {
              e.preventDefault()
              setDropTarget(node.path)
            }
          }}
          onDragLeave={() => setDropTarget(null)}
          onDrop={(e) => {
            const id = e.dataTransfer.getData('text/margin-note')
            setDropTarget(null)
            if (id) updateNote(id, { folder: node.path })
          }}
        >
          <span
            className={cx('twisty', !node.children.length && 'leaf')}
            onClick={(e) => {
              e.stopPropagation()
              toggle(node.path)
            }}
          >
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
          <span className="nav-icon">{active ? <FolderOpen size={16} /> : <Folder size={16} />}</span>
          <span className="nav-label">{node.name}</span>
          <span className="count">{counts.get(node.path) || ''}</span>
        </button>
        {open && node.children.map((c) => renderFolder(c, depth + 1))}
      </div>
    )
  }


  return (
    <nav className="sidebar" style={{ width: sidebarWidth }}>
      <div className="side-top">
        <div className="brand">
          <img className="logo" src={logo} alt="" />
          Margin
        </div>
        <button className="icon-btn sm" title={`Hide sidebar  ${hint('sidebar')}`} onClick={() => setPref('sidebar', false)}>
          <PanelLeftClose size={16} />
        </button>
      </div>

      <button className="search-box" onClick={() => ui({ palette: { mode: 'search' } })}>
        <Search size={15} />
        <span>Search</span>
        <kbd>{hint('search')}</kbd>
      </button>

      <div className="side-actions">
        <button className="btn primary grow" onClick={() => newNote('note')} title={`New note  ${hint('new')}`}>
          <Plus size={15} /> New note
        </button>
        <button
          className="btn icon"
          title="New…"
          onClick={(e) =>
            openMenu(e, [
              { label: 'Note', icon: <FilePlus2 size={15} />, hint: hint('new'), onSelect: () => newNote('note') },
              { label: 'Canvas', icon: <LayoutDashboard size={15} />, onSelect: () => newNote('canvas') },
              { label: 'Scratch note', icon: <Hourglass size={15} />, hint: hint('scratch'), onSelect: () => newNote('scratch') },
              { label: 'Meeting note', icon: <Users size={15} />, hint: hint('meeting'), onSelect: () => void newMeeting() },
              { label: 'Person note (1:1s)', icon: <User size={15} />, onSelect: () => void newPerson() },
              { label: 'From a template…', icon: <LayoutTemplate size={15} />, onSelect: () => ui({ palette: { mode: 'template' } }) },
              { label: 'Research note', icon: <BookMarked size={15} />, onSelect: () => newNote('article') },
              { separator: true },
              { label: 'Notebook', icon: <FolderPlus size={15} />, onSelect: () => createFolder() },
            ])
          }
        >
          <ChevronDown size={15} />
        </button>
        <button className="btn icon" title={`Quick capture  ${hint('capture')}`} onClick={() => ui({ capture: 'note' })}>
          <Zap size={15} />
        </button>
      </div>

      <div className="side-scroll">
        <div className="nav-group">
          <NavItem icon={<Home size={16} />} label="Home" active={is('home')} hint={hint('home')} onClick={() => go({ name: 'home' })} />
          {shown('today') && (
            <NavItem icon={<CalendarCheck size={16} />} label="Today" active={!!todayNote && activeNote === todayNote.id} hint={hint('daily')} onClick={() => openDaily()} />
          )}
          {shown('journal') && <NavItem icon={<BookOpenText size={16} />} label="Journal" active={is('journal')} hint={hint('journal')} onClick={() => go({ name: 'journal' })} />}
          {shown('calendar') && (
            <NavItem icon={<CalendarDays size={16} />} label="Calendar" active={is('calendar')} hint={hint('calendar')} onClick={() => go({ name: 'calendar' })} />
          )}
          {shown('all') && <NavItem icon={<Files size={16} />} label="All notes" count={list.length} active={is('all')} hint={hint('all')} onClick={() => go({ name: 'all' })} />}
          {shown('tasks') && (
            <>
              <NavItem icon={<ListChecks size={16} />} label="Tasks" count={dueNow || undefined} active={is('tasks') && !taskView} hint={hint('tasks')} onClick={() => go({ name: 'tasks' })} />
              {triageOpen !== null && (
                <button className={cx('nav-item sub', taskView === 'triage' && 'active')} title="Suggested tasks from your triage note" onClick={() => go({ name: 'tasks', view: 'triage' })}>
                  <span className="nav-icon list-triage">
                    <ListFilter size={13} />
                  </span>
                  <span className="nav-label">Triage</span>
                  {triageOpen > 0 && <span className="count">{triageOpen}</span>}
                </button>
              )}
              {taskLists.map((v) => (
                <button
                  key={v.id}
                  className={cx('nav-item sub', taskView === v.id && 'active', v.warn && v.count > 0 && 'warn', v.over && 'over')}
                  title={v.title}
                  onClick={() => go({ name: 'tasks', view: v.id })}
                  onContextMenu={(e) =>
                    v.savedId &&
                    openMenu(e, [
                      { label: 'Rename…', onSelect: () => void renameTaskView(v.savedId!) },
                      { separator: true },
                      { label: 'Delete this filter', danger: true, onSelect: () => deleteTaskView(v.savedId!) },
                    ])
                  }
                >
                  <span className={cx('nav-icon', !v.savedId && `list-${v.id}`)}>{v.savedId ? <Filter size={13} /> : listIcon(v.id) ?? <i className="nav-dot" />}</span>
                  <span className="nav-label">{v.label}</span>
                  {v.count > 0 && <span className="count">{v.count}</span>}
                </button>
              ))}
              <button className={cx('nav-item sub', is('review') && 'active')} title="Weekly review: the balance of focus and urgent work, and every project's next step" onClick={() => go({ name: 'review' })}>
                <span className="nav-icon list-review">
                  <CalendarCheck size={13} />
                </span>
                <span className="nav-label">Weekly review</span>
              </button>
            </>
          )}
          {shown('research') && (
            <NavItem
              icon={<BookMarked size={16} />}
              label="Research"
              count={list.filter((n) => n.type === 'article').length}
              active={is('research')}
              hint={hint('research')}
              onClick={() => go({ name: 'research' })}
            />
          )}
          {shown('scratch') && (
            <NavItem icon={<Hourglass size={16} />} label="Scratch" count={list.filter((n) => n.type === 'scratch').length} active={is('scratch')} onClick={() => go({ name: 'scratch' })} />
          )}
          {/* Only while something is in the trash, or while it is open. */}
          {shown('trash') && (trashCount > 0 || is('trash')) && (
            <NavItem icon={<Trash2 size={16} />} label="Recently deleted" count={trashCount} active={is('trash')} onClick={() => go({ name: 'trash' })} />
          )}
        </div>

        {showCalendar && <MiniCalendar />}

        {shown('pinned') && pinned.length > 0 && (
          <div className="nav-group">
            <div className="nav-head">Pinned</div>
            {pinned.map((n) => (
              <button key={n.id} className={cx('nav-item', activeNote === n.id && 'active', taskOver === n.id && 'drop')} onClick={(e) => openFromClick(e, n.id)} onContextMenu={(e) => openMenu(e, noteMenu(n))} {...noteDropProps(n.id, taskOver, setTaskOver)}>
                <span className="nav-icon">
                  <NoteIcon note={n} />
                </span>
                <span className="nav-label">{displayTitle(n)}</span>
              </button>
            ))}
          </div>
        )}

        {shown('recent') && recentNotes.length > 0 && (
          <div className="nav-group">
            <div className="nav-head">Recent</div>
            {recentNotes.map((n) => (
              <button key={n.id} className={cx('nav-item', activeNote === n.id && 'active', taskOver === n.id && 'drop')} onClick={(e) => openFromClick(e, n.id)} onContextMenu={(e) => openMenu(e, noteMenu(n))} {...noteDropProps(n.id, taskOver, setTaskOver)}>
                <span className="nav-icon">
                  <NoteIcon note={n} />
                </span>
                <span className="nav-label">{displayTitle(n)}</span>
              </button>
            ))}
          </div>
        )}

        {shown('notebooks') && (
          <div className="nav-group">
            <div className="nav-head">
              Notebooks
              <button className="icon-btn xs" title="New notebook" onClick={() => createFolder()}>
                <Plus size={13} />
              </button>
            </div>
            {tree.length === 0 && <p className="nav-empty">No notebooks yet</p>}
            {tree.map((n) => renderFolder(n, 0))}
          </div>
        )}

        {shown('tags') && tags.length > 0 && (
          <div className="nav-group">
            <div className="nav-head">Tags</div>
            <div className="tag-cloud">
              {(allTags ? tags : tags.slice(0, 12)).map(([tag, count]) => (
                <button key={tag} className={cx('chip tag', route.name === 'tag' && route.tag === tag && 'active')} style={tagStyle(tag)} onClick={() => go({ name: 'tag', tag })}>
                  <Hash size={11} />
                  {tag}
                  <span className="count">{count}</span>
                </button>
              ))}
              {tags.length > 12 && (
                <button className="chip more" onClick={() => setAllTags(!allTags)}>
                  {allTags ? 'Show fewer' : `+${tags.length - 12} more`}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="side-foot">
        <button className="btn ghost sm" title={`Settings  ${hint('prefs')}`} onClick={() => ui({ prefs: true })}>
          <Settings2 size={15} /> Settings
        </button>
        <button className="btn ghost sm" title="Keyboard shortcuts  ?" onClick={() => ui({ help: true })}>
          <Keyboard size={15} /> Shortcuts
        </button>
      </div>
    </nav>
  )
}
