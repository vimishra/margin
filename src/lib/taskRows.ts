// Small rules for how the Tasks view and the sidebar show things, kept apart from the components so that
// `npm run test:page` (scripts/page-check.mjs) can check them.

/**
 * The program that writes tasks puts " - " between a task's words and where it came from ("… Backfills - [chat](…)").
 * The link is drawn as a pill, which is separation enough, so the hyphen before a pill is not drawn. Only in the row:
 * the note's text and the task's own text are as written. A hyphen before anything else stays. The links that are
 * pills are the ones the CSS draws as pills: `.task-text a:not(.wikilink):not(.hashtag):not(.shortlink)`.
 */
export const withoutPillHyphen = (html: string) => html.replace(/\s+[-–—]\s+(?=<a\s(?![^>]*\bclass="[^"]*\b(?:wikilink|hashtag|shortlink)\b))/g, ' ')

/**
 * A folder kept out of the sidebar's Notebooks list when `settings.hideUnderscoreFolders` is on: its name, or a
 * folder it is in, starts with an underscore. Such folders hold a tool's own files (`_agents`), not notebooks.
 */
export const isToolFolder = (path: string) => path.split('/').some((p) => p.startsWith('_'))

/**
 * The counts beside "Tasks for this day". Each number says what it counts, and a zero is left out: "2 focus",
 * "2 focus · 3 for today", "3 open · 1 overdue". The focus tasks (today's note only) are not among the day's own,
 * so with them the day's own open tasks read "for today", not "open": every task in the panel may be open.
 * With nothing left at all (the day's tasks are all ticked) it reads "0 open".
 */
export function dayCount(n: { focus: number; left: number; late: number; carried: number }): string {
  const parts = [
    n.focus ? `${n.focus} focus` : '',
    n.left ? `${n.left} ${n.focus ? 'for today' : 'open'}` : '',
    n.late ? `${n.late} overdue` : '',
    n.carried ? `${n.carried} from earlier days` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : '0 open'
}
