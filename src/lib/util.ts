import type React from 'react'
import type { Note } from '../types'

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
export const MOD = isMac ? '⌘' : 'Ctrl+'
export const ALT = isMac ? '⌥' : 'Alt+'

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')
export const uid = () => Math.random().toString(36).slice(2, 8)

const pad = (n: number) => String(n).padStart(2, '0')
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const today = () => ymd(new Date())
export const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s)
export function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
export function addDays(s: string, n: number): string {
  const d = parseYmd(s)
  d.setDate(d.getDate() + n)
  return ymd(d)
}
export const clock = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

export function longDate(s: string): string {
  return parseYmd(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

export function dailyLabel(s: string): string {
  const t = today()
  if (s === t) return 'Today'
  if (s === addDays(t, -1)) return 'Yesterday'
  if (s === addDays(t, 1)) return 'Tomorrow'
  return parseYmd(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
}

/** "4th", "21st", "12th": a day of the month as English says it. */
export const ordinal = (n: number) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'))

/** Whether this computer reads dates in English; ordinals ("4th") are written only then. */
const readsEnglish = () => typeof navigator === 'undefined' || /^en\b/i.test(navigator.language || 'en')

/**
 * The name a daily note is shown under: "Wed, Nov 4th, 2026". Only how it is shown: the note is still the file
 * 2026-11-04.md with the title 2026-11-04, and links to it are still [[2026-11-04]]. In another language than
 * English the computer's own short form is used, without the ordinal.
 */
export function dailyTitle(s: string, english = readsEnglish()): string {
  const d = parseYmd(s)
  if (!english) return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-US', o)
  return `${part({ weekday: 'short' })}, ${part({ month: 'short' })} ${ordinal(d.getDate())}, ${d.getFullYear()}`
}

/** A daily note's name on its tab, where room is short: "Wed, Nov 4". The tab's tooltip has the year. */
export function dailyTabTitle(s: string, english = readsEnglish()): string {
  return parseYmd(s).toLocaleDateString(english ? 'en-US' : undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

const isDaily = (n: Note) => n.type === 'daily' && isYmd(n.title)

/** Daily notes are stored as 2026-10-06.md but shown as a readable date. */
export function displayTitle(n: Note): string {
  return isDaily(n) ? dailyTitle(n.title) : n.title
}

/** A note's name on its tab: a daily note's is shortened. */
export function tabTitle(n: Note): string {
  return isDaily(n) ? dailyTabTitle(n.title) : n.title
}

/**
 * What a note is found by when its name is typed: the name as shown, and for a daily note the date in full too
 * ("Wednesday, November 4, 2026"), so "november" and "wednesday" still find it.
 */
export function searchTitle(n: Note): string {
  return isDaily(n) ? `${dailyTitle(n.title)} ${longDate(n.title)}` : n.title
}

export function relTime(iso: string): string {
  const d = new Date(iso)
  const diff = Date.now() - d.getTime()
  const min = Math.round(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24 && ymd(d) === today()) return `${hr}h ago`
  if (ymd(d) === addDays(today(), -1)) return 'yesterday'
  const days = Math.round(diff / 86400000)
  if (days < 7) return `${days}d ago`
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
}

export function expiresIn(iso?: string): string {
  if (!iso) return ''
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return 'expiring now'
  const hours = ms / 3600000
  if (hours < 1) return `${Math.max(1, Math.round(ms / 60000))} min left`
  if (hours < 36) return `${Math.round(hours)}h left`
  return `${Math.round(hours / 24)} days left`
}

/** Plain-text preview of markdown content. */
export function snippet(content: string, length = 160): string {
  return content
    .slice(0, length * 4)
    .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
    .replace(/```[a-z]*\n?/g, ' ')
    .replace(/\$\$?/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/^\s*[-*+]\s+\[[ xX-]\]\s*/gm, '')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, length)
}

export function wordCount(content: string): number {
  const text = content.replace(/<!--[\s\S]*?-->/g, ' ').trim()
  return text ? text.split(/\s+/).length : 0
}

export function download(filename: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const local = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem('margin.' + key)
      return raw === null ? fallback : (JSON.parse(raw) as T)
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem('margin.' + key, JSON.stringify(value))
    } catch {
      /* storage unavailable */
    }
  },
}

/** First day of the week for the user's region: 0 is Sunday, 1 is Monday. */
export function firstWeekday(): number {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & { weekInfo?: { firstDay: number }; getWeekInfo?: () => { firstDay: number } }
    const info = loc.getWeekInfo?.() ?? loc.weekInfo
    if (info) return info.firstDay % 7
  } catch {
    /* fall through */
  }
  return 0
}

// Tag colours are chosen from the tag's name, so a tag keeps one colour everywhere and needs no setting.
/** The hue for a tag. Nested tags (work/atlas) take the colour of their first part, so a family looks alike. */
export function tagHue(tag: string): number {
  const root = tag.replace(/^#/, '').split('/')[0].toLowerCase()
  let h = 2166136261
  for (let i = 0; i < root.length; i++) h = Math.imul(h ^ root.charCodeAt(i), 16777619) >>> 0
  // Steps of the golden angle spread names evenly round the colour wheel, so few tags end up alike.
  return Math.round(((h % 997) * 137.508) % 360)
}
/** Inline style that gives an element its tag's colour (see the "tag colours" rules in styles.css). */
export const tagStyle = (tag: string) => ({ '--tag-hue': tagHue(tag) }) as React.CSSProperties
