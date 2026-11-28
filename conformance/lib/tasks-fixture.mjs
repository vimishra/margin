// A notes folder of tasks, and which lists each must be in, worked out by hand from the specification (sections 12.1
// and 12.4), never from any program's output. Dates are relative to `T`, the "today" the lists are taken for, so the
// same folder serves the command-line tool (with --today) and the app (with the real date).
import { addDays, note, write } from './vault.mjs'

/**
 * Each task: its text as listed (details removed), the line written in the note, and the lists it belongs to.
 * `week` is decided from the dates, since it depends on the weekday of T (weeks run Monday to Sunday, section 20).
 */
export function taskFixture(T) {
  const d = (n) => addDays(T, n)
  const tasks = [
    // The Inbox note: the note titled Inbox in the notebook Inbox.
    { id: 'A', note: 'Inbox', text: 'Inbox plain errand', line: '- [ ] Inbox plain errand', lists: ['inbox', 'open'] },
    { id: 'B', note: 'Inbox', text: 'Inbox planned later', line: `- [ ] Inbox planned later >${d(2)}`, planned: d(2), lists: ['upcoming', 'open', 'month'] },
    { id: 'C', note: 'Inbox', text: 'Inbox due now', line: `- [ ] Inbox due now @due(${T})`, due: T, lists: ['inbox', 'today', 'open', 'month'] },
    { id: 'D', note: 'Inbox', text: 'Inbox parked idea', line: '- [ ] Inbox parked idea >someday', someday: true, lists: ['someday', 'open'] },
    // Another note in the Inbox notebook is not the Inbox.
    { id: 'E', note: 'Inbox Other', text: 'Sibling of the inbox', line: '- [ ] Sibling of the inbox', lists: ['anytime', 'undated', 'open'] },
    // An ordinary project note, under the heading Plan.
    { id: 'F', note: 'Alpha', text: 'Planned yesterday item', line: `- [ ] Planned yesterday item >${d(-1)}`, planned: d(-1), heading: 'Plan', lists: ['today', 'anytime', 'open'] },
    { id: 'G', note: 'Alpha', text: 'Due yesterday item', line: `- [ ] Due yesterday item @due(${d(-1)}) P2`, due: d(-1), priority: 2, heading: 'Plan', lists: ['today', 'overdue', 'anytime', 'open'] },
    { id: 'K', note: 'Alpha', text: 'Planned today urgent', line: `- [ ] Planned today urgent P1 >${T}`, planned: T, priority: 1, heading: 'Plan', lists: ['today', 'anytime', 'open', 'month'] },
    { id: 'I', note: 'Alpha', text: 'Planned tomorrow item', line: `- [ ] Planned tomorrow item >${d(1)} P1`, planned: d(1), priority: 1, heading: 'Plan', lists: ['upcoming', 'open', 'month'] },
    { id: 'J', note: 'Alpha', text: 'Someday but due now', line: `- [ ] Someday but due now >someday @due(${T})`, someday: true, due: T, heading: 'Plan', lists: ['someday', 'today', 'open', 'month'] },
    { id: 'H', note: 'Alpha', text: 'Due in two weeks', line: `- [ ] Due in two weeks @due(${d(13)})`, due: d(13), heading: 'Later', lists: ['anytime', 'open', 'month'] },
    { id: 'L', note: 'Alpha', text: 'Nested tag item #alpha/beta', line: '- [ ] Nested tag item #alpha/beta p3', priority: 3, tags: ['alpha/beta'], heading: 'Later', lists: ['anytime', 'undated', 'open'] },
    { id: 'R', note: 'Alpha', text: 'Repeating reminder item', line: `- [ ] Repeating reminder item @repeat(weekly) @remind(${d(3)} 9:05)`, repeat: 'weekly', remind: `${d(3)} 09:05`, heading: 'Later', lists: ['anytime', 'undated', 'open'] },
    { id: 'O', note: 'Alpha', text: 'Star bullet item', line: '* [ ] Star bullet item', heading: 'Later', lists: ['anytime', 'undated', 'open'] },
    { id: 'P', note: 'Alpha', text: 'Numbered list item', line: '1. [ ] Numbered list item', heading: 'Later', lists: ['anytime', 'undated', 'open'] },
    { id: 'Q', note: 'Alpha', text: 'Quoted task item', line: '> - [ ] Quoted task item', heading: 'Later', lists: ['anytime', 'undated', 'open'] },
    { id: 'M', note: 'Alpha', text: 'Finished earlier item', line: `- [x] Finished earlier item @done(${d(-2)})`, done: true, doneOn: d(-2), heading: 'Later', lists: ['logbook'] },
    { id: 'N', note: 'Alpha', text: 'Dropped earlier item', line: `- [-] Dropped earlier item @cancelled(${d(-1)})`, done: true, cancelled: true, doneOn: d(-1), heading: 'Later', lists: ['logbook'] },
    { id: 'S', note: 'Daily', text: 'Daily planned item', line: `- [ ] Daily planned item >${T}`, planned: T, lists: ['today', 'anytime', 'open', 'month'] },
  ]
  // Tasks that no list may hold.
  const excluded = [
    { text: 'Template only item', why: 'tasks in the Templates notebook are left out (12.1)' },
    { text: 'Hidden folder item', why: 'entries starting with . are not notes (3.1)' },
    { text: 'Attachments folder item', why: 'the attachments folder is not a notebook (3.1)' },
    { text: 'Triage suggestion item', why: 'the triage note is left out of every list (12.3f)' },
    { text: 'Fenced code item', why: 'lines in fenced code are not tasks (12.1)' },
  ]
  const monday = (() => {
    const [y, m, dd] = T.split('-').map(Number)
    const wd = (new Date(y, m - 1, dd).getDay() + 6) % 7
    return addDays(T, -wd)
  })()
  const sunday = addDays(monday, 6)
  for (const t of tasks) {
    const days = [t.planned, t.due].filter(Boolean)
    if (!t.done && days.some((x) => x >= monday && x <= sunday)) t.lists.push('week')
  }
  return { tasks, excluded, T, week: [monday, sunday] }
}

/** The notes of the fixture, written into `vault`. Returns where each task's line is (relative path, 1-based line). */
export function writeTaskFixture(vault, T) {
  const fx = taskFixture(T)
  const lines = (id) => fx.tasks.filter((t) => t.note === id).map((t) => t.line)
  const at = {}
  const put = (rel, fields, pageLines) => {
    const text = note(fields, pageLines.join('\n'))
    write(vault, rel, text)
    text.split('\n').forEach((l, i) => {
      const t = fx.tasks.find((x) => x.line === l)
      if (t) at[t.id] = { rel, line: i + 1 }
    })
  }
  put('Inbox/Inbox.md', { id: 'fxinbox001', created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, lines('Inbox'))
  put('Inbox/Inbox Other.md', { id: 'fxinbox002', created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, lines('Inbox Other'))
  const alpha = lines('Alpha')
  put('Work/Alpha.md', { id: 'fxalpha001', tags: ['project'], created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, [
    'Intro text.',
    '',
    '## Plan',
    '',
    ...alpha.slice(0, 5),
    '- [ ]    ',
    '```',
    '- [ ] Fenced code item',
    '```',
    '',
    '## Later',
    '',
    ...alpha.slice(5),
  ])
  put(`Daily/${T}.md`, { id: 'fxdaily001', type: 'daily', created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, ['## Log', '', ...lines('Daily')])
  put('Templates/Template note.md', { id: 'fxtempl001', created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, ['- [ ] Template only item'])
  put('.hidden/Hidden.md', { id: 'fxhidden01', created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, ['- [ ] Hidden folder item'])
  write(vault, 'attachments/Stray.md', '- [ ] Attachments folder item\n')
  put('Triage.md', { id: 'fxtriage01', created: '2026-01-01T09:00:00.000Z', updated: '2026-01-01T09:00:00.000Z' }, ['## Triage run', '', '- [ ] Triage suggestion item'])
  write(vault, '.margin/config.json', JSON.stringify({ attachments: 'attachments', folderTags: {}, triage: { note: 'Triage.md' } }, null, 2))
  return { ...fx, at }
}

/** The lists every build must offer (section 12.4), as the command-line tool names them (section 19). */
export const LISTS = ['inbox', 'today', 'upcoming', 'anytime', 'someday', 'logbook', 'overdue', 'week', 'month', 'undated', 'open']
