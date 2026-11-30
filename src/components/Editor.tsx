import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { type Match, findMatches, isearchHighlight, setMatches, smartLineStart } from './isearch'
import { EditorState, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  type ViewUpdate,
  drawSelection,
  dropCursor,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightSyntax, highlightTag } from '../lib/highlightSyntax'
import { languages } from '@codemirror/language-data'
import { HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { tags as t } from '@lezer/highlight'
import { uploadAsMarkdown } from '../api'
import { linkHref } from '../lib/markdown'
import { fillTemplate, openDatePicker, templates, timeNow, toast, updateNote, useStore } from '../store'
import { resolver, tagCounts } from '../lib/links'
import { blockIdOf, blocksOf, headingText, newBlockId } from '../lib/blocks'
import { parseDatePhrase } from '../lib/dates'
import { TASK_LINE, parseRemind, parseTaskText, tasksOf, withDetails } from '../lib/tasks'
import { pickDayFor } from '../taskDrag'
import { taskDragEditor } from './taskDragEditor'
import { parseRepeat } from '../lib/repeat'
import { BLOCK_LISTS, BLOCK_SETTINGS } from '../lib/taskQuery'
import { dailyLabel, isYmd, longDate, today, tagHue } from '../lib/util'
import { livePreview } from './livePreview'
import { cycleNote, cycleSection, externalChange, foldBelowHere, foldCommand, folding, foldOnlySectionsAndLists, foldToLevel, restoreFolds } from './folding'
import { cellsFromClipboard, serializeTable, tableFromCells } from './tableWidget'
import { textChanges } from '../lib/textDiff'
import { moveTaskFromEditor, triageKey, triageTasksAt, isTriageNote } from '../triageEditor'
import { triageAct } from '../triage'
import { type ListKind, editorNote, moveListItem, shiftListItem, toggleCancel, toggleDone, toggleList } from './lists'
import { syntaxTree } from '@codemirror/language'

export interface EditorHandle {
  focus(): void
  insert(text: string): void
  wrap(before: string, after?: string, placeholder?: string): void
  prefixLines(prefix: string): void
  /** Insert a markdown link, leaving the cursor where the missing part goes. */
  insertLink(): void
  toggleList(kind: ListKind): void
  /** Tick or untick the task under the cursor. */
  toggleDone(): void
  /** Cancel the task under the cursor, or reopen it when it is cancelled. */
  toggleCancel(): void
  /** Change a detail of the task under the cursor: its priority, due date or planned day, or plan it for today. */
  taskEdit(kind: 'priority' | 'due' | 'when' | 'today'): void
  /** Move the task under the cursor into another note: by the triage rules in the triage note; `pick` always asks. */
  taskMove(pick: boolean): void
  /** Ask for a day and move the task at the cursor into that day's daily note, under Planned. */
  taskToDay(): void
  scrollToLine(line: number): void
  /** Bring a place into view and light up its line briefly, without moving the cursor or taking the keyboard. */
  peek(pos: number): void
  /** Select a range of text and bring it to the middle of the view. */
  reveal(from: number, to: number): void
  upload(files: File[]): void
  /** Open the find (and replace) bar, as ⌘F does in the editor. */
  find(): void
  /**
   * A link to the line the cursor is on, in a note called `title`: [[title#Heading]] on a heading, otherwise
   * [[title#^id]], adding the id to the line first if it has none. Null on an empty line.
   */
  blockLink(title: string): string | null
  /** The selection in the page, and the cursor's line (0-based), for reorganising notes. */
  selection(): { from: number; to: number; line: number } | null
  /** Fold or unfold at the cursor, or all of the note. */
  fold(kind: 'toggle' | 'fold' | 'unfold' | 'foldAll' | 'unfoldAll' | 'foldBelow' | 'level1' | 'level2' | 'level3'): void
}

interface Props {
  value: string
  onChange: (value: string) => void
  onFollowLink: (target: string, side?: boolean, anchor?: string) => void
  autoFocus?: boolean
  /** Render markdown in place, Obsidian-style. */
  live?: boolean
  spellcheck?: boolean
  autoPair?: boolean
  lineNumbers?: boolean
  /** The note being edited, to remember what is folded in it. */
  foldKey?: string
  /** Called with the selected text whenever the selection changes ('' when nothing is selected), for the status bar. */
  onSelection?: (text: string) => void
}

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: 'var(--h1-size)', color: 'var(--h1-color)', fontWeight: '700', letterSpacing: '-0.015em' },
  { tag: t.heading2, fontSize: 'var(--h2-size)', color: 'var(--h2-color)', fontWeight: '700', letterSpacing: '-0.012em' },
  { tag: t.heading3, fontSize: 'var(--h3-size)', color: 'var(--h3-color)', fontWeight: '600' },
  { tag: t.heading4, fontSize: 'var(--h4-size)', color: 'var(--h4-color)', fontWeight: '600' },
  { tag: [t.heading5, t.heading6], fontSize: 'var(--h5-size)', color: 'var(--h5-color)', fontWeight: '600' },
  { tag: t.strong, fontWeight: '700', fontSize: 'var(--bold-size)', color: 'var(--bold-color)' },
  { tag: t.emphasis, fontStyle: 'italic', fontSize: 'var(--italic-size)', color: 'var(--italic-color)' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--text-3)' },
  { tag: highlightTag, class: 'cm-highlight' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--text-3)' },
  { tag: t.monospace, fontFamily: 'var(--mono)', fontSize: '0.9em', color: 'var(--code)' },
  { tag: t.quote, color: 'var(--text-2)' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--text-4)' },
  { tag: t.labelName, color: 'var(--text-3)' },
  // Code inside fenced blocks
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword, t.modifier, t.self], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character, t.attributeValue], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: 'var(--syn-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName)), t.macroName], color: 'var(--syn-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--syn-type)' },
  { tag: [t.attributeName, t.propertyName], color: 'var(--syn-property)' },
  { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--syn-punct)' },
])

/** Briefly lights up the line a jump landed on. The value is a position in that line, or null to clear. */
const flashLine = StateEffect.define<number | null>()
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(flashLine)) value = e.value == null ? Decoration.none : Decoration.set([Decoration.line({ class: 'cm-jump-flash' }).range(tr.state.doc.lineAt(Math.min(e.value, tr.state.doc.length)).from)])
    }
    return value
  },
  provide: (f) => EditorView.decorations.from(f),
})

const decorator = new MatchDecorator({
  regexp: /\[\[[^\]\n]+\]\]|(?<![\w&])#[A-Za-z][\w/-]*|\$\$?[^$\n]+\$\$?/g,
  decoration: (m) =>
    m[0].startsWith('#')
      ? Decoration.mark({ class: 'cm-hashtag', attributes: { style: `--tag-hue: ${tagHue(m[0])}` } })
      : Decoration.mark({ class: m[0].startsWith('[[') ? 'cm-wikilink' : 'cm-math' }),
})

/** Tags, note links and math, marked so they stand out. Also used by the task capture box. */
export const marks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = decorator.createDeco(view)
    }
    update(u: ViewUpdate) {
      this.decorations = decorator.updateDeco(u, this.decorations)
    }
  },
  { decorations: (v) => v.decorations },
)

/** A whole web address and nothing else. */
const WEB_URL = /^(?:https?:\/\/|mailto:|www\.)\S+$/i

const LINE_MARKUP = /^(\s*)(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+|(?:>\s?)+)?/

/**
 * Slash commands: type "/" at the start of a line or after a space to pick a block or insert something.
 * Typing more letters narrows the list ("/h2", "/table", "/tom").
 */
function slashCommands(ctx: CompletionContext) {
  const word = ctx.matchBefore(/\/[\w-]*/)
  if (!word) return null
  const line = ctx.state.doc.lineAt(word.from)
  const before = line.text.slice(0, word.from - line.from)
  // Not in the middle of a word, a path or a web address.
  if (before && !/\s$/.test(before)) return null
  for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(ctx.state).resolveInner(word.from, -1); n; n = n.parent) {
    if (/Code|URL|Link|HTML/.test(n.name)) return null
  }

  /** Change what kind of line this is (heading, list item, quote), keeping its text. */
  const block = (prefix: string) => (view: EditorView, _c: unknown, from: number, to: number) => {
    const l = view.state.doc.lineAt(from)
    const text = l.text.slice(0, from - 1 - l.from) + l.text.slice(to - l.from)
    const m = LINE_MARKUP.exec(text)!
    const indent = m[1]
    const body = text.slice(m[0].length)
    const next = indent + (prefix === '1. ' ? numberAfter(view, l.number, indent.length) : prefix) + body
    view.dispatch({ changes: { from: l.from, to: l.to, insert: next }, selection: { anchor: l.from + next.length - body.length + Math.max(0, from - 1 - l.from - m[0].length) } })
  }
  /** Replace the typed command with text; "‸" marks where the cursor goes, "‹…›" a part left selected. */
  const insert = (template: string | (() => string), ownLine = false) => (view: EditorView, _c: unknown, from: number, to: number) => {
    const l = view.state.doc.lineAt(from)
    let text = typeof template === 'function' ? template() : template
    if (ownLine && l.text.slice(0, from - 1 - l.from).trim()) text = '\n' + text
    const sel = /‹([^›]*)›/.exec(text)
    const caret = text.replace(/‹|›/g, '').indexOf('‸')
    const clean = text.replace(/‹|›/g, '').replace('‸', '')
    const start = from - 1
    const anchor = sel ? start + text.indexOf('‹') - (caret >= 0 && caret < text.indexOf('‹') ? 1 : 0) : start + (caret >= 0 ? caret : clean.length)
    view.dispatch({ changes: { from: start, to, insert: clean }, selection: sel ? { anchor, head: anchor + sel[1].length } : { anchor } })
  }
  const dayFirst = useStore.getState().settings.dayFirst
  const date = (phrase: string) => () => parseDatePhrase(phrase, dayFirst) || ''
  /** Insert the start of a detail and open its suggestions straight away. */
  const suggest = (text: string) => (view: EditorView, c: unknown, from: number, to: number) => {
    insert(text)(view, c, from, to)
    startCompletion(view)
  }

  const options: Completion[] = [
    { label: 'Heading 1', detail: '#', apply: block('# '), section: 'Blocks' },
    { label: 'Heading 2', detail: '##', apply: block('## '), section: 'Blocks' },
    { label: 'Heading 3', detail: '###', apply: block('### '), section: 'Blocks' },
    { label: 'Bulleted list', detail: '-', apply: block('- '), section: 'Blocks' },
    { label: 'Numbered list', detail: '1.', apply: block('1. '), section: 'Blocks' },
    { label: 'Task', detail: '- [ ]', apply: block('- [ ] '), section: 'Blocks' },
    { label: 'To-do', detail: '- [ ]', apply: block('- [ ] '), section: 'Blocks' },
    { label: 'Quote', detail: '>', apply: block('> '), section: 'Blocks' },
    { label: 'Callout', detail: '> [!note]', apply: block('> [!note] '), section: 'Blocks' },
    {
      label: 'Footnote',
      detail: '[^1]',
      section: 'Insert',
      // The next number here, and its footnote line at the end of the note, with the cursor there to write it.
      apply: (view: EditorView, _c: unknown, from: number, to: number) => {
        const doc = view.state.doc.toString()
        const used = [...doc.matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1]))
        const n = (used.length ? Math.max(...used) : 0) + 1
        const ref = `[^${n}]`
        const start = from - 1
        const tail = doc.length - (to - start) + ref.length
        const end = doc.replace(/\s+$/, '').length
        // Straight after the last footnote when the note ends with them, else after a blank line.
        const lastLine = doc.slice(0, end).split('\n').pop() ?? ''
        const trail = doc.slice(end)
        const lead = /^\[\^[^\]\s]+\]:/.test(lastLine) ? (trail.includes('\n') ? '' : '\n') : end === doc.length ? '\n\n' : trail.includes('\n\n') ? '' : '\n'
        const def = `${lead}[^${n}]: `
        view.dispatch({
          changes: [{ from: start, to, insert: ref }, { from: doc.length, insert: def }],
          selection: { anchor: tail + def.length },
          scrollIntoView: true,
        })
      },
    },
    { label: 'Callout: warning', detail: '> [!warning]', apply: block('> [!warning] '), section: 'Blocks' },
    { label: 'Callout: decision', detail: '> [!decision]', apply: block('> [!decision] '), section: 'Blocks' },
    { label: 'Callout: tip', detail: '> [!tip]', apply: block('> [!tip] '), section: 'Blocks' },
    { label: 'Text', detail: 'plain paragraph', apply: block(''), section: 'Blocks' },
    { label: 'Code block', detail: '```', apply: insert('```‹language›\n\n```\n', true), section: 'Insert' },
    { label: 'Table', detail: '| |', apply: insert('\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n\n', true), section: 'Insert' },
    { label: 'Math block', detail: '$$', apply: insert('$$\n‸\n$$\n', true), section: 'Insert' },
    { label: 'Tasks block', detail: '```tasks', apply: insert('```tasks\n‹today›\n```\n', true), section: 'Insert' },
    { label: 'Inline math', detail: '$x$', apply: insert('$‹x^2›$'), section: 'Insert' },
    { label: 'Highlight', detail: '==text==', apply: insert('==‹text›=='), section: 'Insert' },
    { label: 'Divider', detail: '---', apply: insert('\n---\n\n', true), section: 'Insert' },
    { label: 'Link to a note', detail: '[[ ]]', apply: insert('[[‸]]'), section: 'Insert' },
    { label: 'Web link', detail: '[text](url)', apply: insert('[‹text›](https://)'), section: 'Insert' },
    {
      label: 'Image or file',
      detail: 'attach',
      section: 'Insert',
      apply(view: EditorView, _c: unknown, from: number, to: number) {
        view.dispatch({ changes: { from: from - 1, to, insert: '' } })
        const picker = document.createElement('input')
        picker.type = 'file'
        picker.multiple = true
        picker.onchange = () => uploadInto(view, [...(picker.files ?? [])])
        picker.click()
      },
    },
    { label: 'Due today', detail: '@due(…)', apply: insert(() => `@due(${today()})`), section: 'Tasks' },
    { label: 'Due tomorrow', detail: '@due(…)', apply: insert(() => `@due(${date('tomorrow')()})`), section: 'Tasks' },
    { label: 'Due date', detail: 'type a day', apply: insert('@due(‸)'), section: 'Tasks' },
    { label: 'Plan for today', detail: '>date', apply: insert(() => `>${today()}`), section: 'Tasks' },
    { label: 'Plan for tomorrow', detail: '>date', apply: insert(() => `>${date('tomorrow')()}`), section: 'Tasks' },
    { label: 'Plan for a day', detail: 'type a day', apply: insert('>‸'), section: 'Tasks' },
    { label: 'Someday', detail: '>someday', apply: insert('>someday'), section: 'Tasks' },
    { label: 'Repeat', detail: '@repeat(…)', apply: suggest('@repeat('), section: 'Tasks' },
    { label: 'Remind me', detail: '@remind(…)', apply: suggest('@remind('), section: 'Tasks' },
    { label: 'P1 high priority', detail: 'P1', apply: insert('P1 '), section: 'Tasks', boost: 2 },
    { label: 'P2 medium priority', detail: 'P2', apply: insert('P2 '), section: 'Tasks', boost: 1 },
    { label: 'P3 low priority', detail: 'P3', apply: insert('P3 '), section: 'Tasks' },
    { label: 'Today', detail: today(), apply: insert(() => `[[${today()}]]`), section: 'Dates' },
    { label: 'Tomorrow', detail: date('tomorrow')(), apply: insert(() => `[[${date('tomorrow')()}]]`), section: 'Dates' },
    { label: 'Yesterday', detail: date('yesterday')(), apply: insert(() => `[[${date('yesterday')()}]]`), section: 'Dates' },
    { label: 'Date', detail: 'as text', apply: insert(() => today()), section: 'Dates' },
    // In bold unless the setting is off (a setting saved before it existed counts as on), like a capture's timestamp.
    { label: 'Time', detail: 'now', apply: insert(() => (useStore.getState().settings.boldTime === false ? timeNow() : `**${timeNow()}**`)), section: 'Dates' },
    ...templates().map(
      (t): Completion => ({ label: `Template: ${t.title}`, detail: 'insert', apply: insert(() => fillTemplate(t.content, t.title), true), section: 'Templates' }),
    ),
  ]
  return { from: word.from + 1, options, validFor: /^[\w-]*$/ }
}

/** The number a new numbered item should take: one more than a numbered item directly above at the same indent. */
function numberAfter(view: EditorView, lineNumber: number, indent: number): string {
  if (lineNumber > 1) {
    const m = /^(\s*)(\d+)[.)]\s/.exec(view.state.doc.line(lineNumber - 1).text)
    if (m && m[1].length === indent) return `${Number(m[2]) + 1}. `
  }
  return '1. '
}

/** Whether the cursor is on a filter line of a ```tasks block (not on its fences). */
function inTaskBlock(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name !== 'FencedCode') continue
    const info = n.getChild('CodeInfo')
    if (!info || state.sliceDoc(info.from, info.to).trim().toLowerCase() !== 'tasks') return false
    const line = state.doc.lineAt(pos)
    const last = state.doc.lineAt(n.to)
    return line.number > state.doc.lineAt(n.from).number && !(line.number === last.number && /^\s*(```|~~~)/.test(last.text))
  }
  return false
}

/**
 * Suggestions inside a ```tasks block: tags (even at the start of a line, where elsewhere "#" starts a heading),
 * the list names with what each shows, and the values after "group:" and "from:". Links ("[[") are suggested as
 * everywhere. False when the cursor is not in a block, null when there is nothing to suggest.
 */
function taskBlockCompletions(ctx: CompletionContext) {
  if (!inTaskBlock(ctx.state, ctx.pos)) return false
  const tag = ctx.matchBefore(/(?<![\w&])#[\w/-]*/)
  if (tag) {
    return { from: tag.from + 1, options: tagCounts(useStore.getState().notes).map(([label, n]) => ({ label, detail: `${n} note${n === 1 ? '' : 's'}` })), validFor: /^[\w/-]*$/ }
  }
  const setting = ctx.matchBefore(/\b(group|from):\s*[a-z]*$/i)
  if (setting) {
    const key = /^(group|from)/i.exec(setting.text)![1].toLowerCase() as 'group' | 'from'
    const start = setting.from + setting.text.length - /[a-z]*$/i.exec(setting.text)![0].length
    return { from: start, options: BLOCK_SETTINGS[key].map(([label, detail], i) => ({ label, detail, boost: -i })), validFor: /^[a-z]*$/i }
  }
  // A list name, which can be several words ("next 30 days"): the longest run of words before the cursor that
  // starts one. With nothing typed, only when asked for (⌃Space).
  const line = ctx.state.doc.lineAt(ctx.pos)
  const before = ctx.state.sliceDoc(line.from, ctx.pos)
  const words = /(?:^|\s)((?:[a-z0-9]+ ){0,2}[a-z0-9]*)$/i.exec(before)
  const typed = words ? words[1] : ''
  for (let cut = 0; cut <= typed.length; cut = typed.indexOf(' ', cut) + 1 || typed.length + 1) {
    const part = typed.slice(cut).toLowerCase()
    if (!part && !ctx.explicit) break
    const lists = BLOCK_LISTS.filter(([name]) => name.startsWith(part) && name !== part)
    const settings = ['group:', 'from:', 'limit '].filter((s) => part && s.startsWith(part))
    if (lists.length || settings.length) {
      return {
        from: ctx.pos - part.length,
        filter: false,
        options: [
          ...lists.map(([label, detail], i) => ({ label, detail, type: 'keyword', boost: -i })),
          ...settings.map((label) => ({ label, detail: label === 'limit ' ? 'At most this many, e.g. limit 10' : label === 'group:' ? 'date, project or priority' : 'daily or notes' })),
        ],
      }
    }
    if (cut >= typed.length) break
  }
  return null
}

/** Suggestions in the task capture box: the same as on a task line in a note, plus priorities, without slash commands. */
export const captureCompletions = (ctx: CompletionContext) => completions(ctx, true)

/**
 * After "[[Note#": the note's headings; after "[[Note#^": its paragraphs and list items. Picking a block that has
 * no id yet gives it one (written into that note) so the link has something to point at.
 */
function anchorCompletions(ctx: CompletionContext) {
  const typed = ctx.matchBefore(/\[\[[^\]\n|#]+#\^?[^\]\n|]*/)
  if (!typed) return null
  const m = /^\[\[([^\]\n|#]+)#(\^?)([^\]\n|]*)$/.exec(typed.text)
  if (!m) return null
  const notes = useStore.getState().notes
  const id = resolver(notes)(m[1])
  const note = id ? notes[id] : undefined
  if (!note) return null
  const from = typed.from + 2 + m[1].length + 1
  const close = (view: EditorView, to: number) => (view.state.sliceDoc(to, to + 2) === ']]' ? '' : ']]')
  if (!m[2]) {
    const heads = note.content.split('\n').map(headingText).filter((h): h is string => !!h && !!h.trim())
    const options: Completion[] = heads.map((h, i) => ({
      label: h.trim(),
      detail: 'heading',
      boost: -i,
      apply: (view: EditorView, _c: unknown, f: number, to: number) => {
        const insert = h.trim() + close(view, to)
        view.dispatch({ changes: { from: f, to, insert }, selection: { anchor: f + insert.length } })
      },
    }))
    options.push({ label: '^', detail: 'Link to a paragraph or list item', boost: -999, apply: '^' })
    return { from, options, validFor: /^[^\]\n|^]*$/ }
  }
  const options: Completion[] = blocksOf(note.content).map((b, i) => ({
    label: b.text.length > 80 ? b.text.slice(0, 80) + '…' : b.text,
    detail: b.id ? '^' + b.id : undefined,
    boost: -i,
    apply: (view: EditorView, _c: unknown, f: number, to: number) => {
      let bid = b.id
      if (!bid) {
        bid = newBlockId()
        if (view.state.facet(editorNote) === note.id) {
          // The link and the block are in this note: give the block its id here, in the same change.
          const line = view.state.doc.line(b.line + 1)
          const end = line.from + line.text.trimEnd().length
          const insert = bid + close(view, to)
          view.dispatch({ changes: [{ from: f, to, insert }, { from: end, to: line.to, insert: ` ^${bid}` }], selection: { anchor: f + insert.length } })
          return
        }
        const lines = note.content.split('\n')
        lines[b.line] = lines[b.line].trimEnd() + ` ^${bid}`
        updateNote(note.id, { content: lines.join('\n') })
      }
      // The "^" is already typed: the suggestion replaces what follows it.
      const insert = bid + close(view, to)
      view.dispatch({ changes: { from: f, to, insert }, selection: { anchor: f + insert.length } })
    },
  }))
  return { from: from + 1, options, filter: true }
}

/** Suggestions while typing: note links, task dates, slash commands and tags. `capture` is the task capture box, where the whole text is one task. */
function completions(ctx: CompletionContext, capture = false) {
  const anchored = capture ? null : anchorCompletions(ctx)
  if (anchored) return anchored
  const link = ctx.matchBefore(/\[\[[^\]\n|]*/)
  if (link) {
    const notes = Object.values(useStore.getState().notes).sort((a, b) => b.updated.localeCompare(a.updated))
    const insert = (title: string) => (view: EditorView, _c: unknown, from: number, to: number) => {
      const closed = view.state.sliceDoc(to, to + 2) === ']]'
      view.dispatch({ changes: { from, to, insert: title + (closed ? '' : ']]') }, selection: { anchor: from + title.length + 2 } })
    }
    const options: Completion[] = notes.map((n, i) => ({
      label: n.title,
      detail: n.type === 'daily' && isYmd(n.title) ? dailyLabel(n.title) : n.folder || undefined,
      type: n.type,
      boost: -i,
      apply: insert(n.title),
    }))
    // "[[tomorrow" or "[[next friday" links to that day's daily note.
    const typed = ctx.state.sliceDoc(link.from + 2, ctx.pos)
    const date = parseDatePhrase(typed, useStore.getState().settings.dayFirst)
    if (date) {
      return {
        from: link.from + 2,
        filter: false,
        options: [{ label: date, detail: longDate(date), type: 'daily', apply: insert(date) }, ...options.filter((o) => o.label.toLowerCase().includes(typed.toLowerCase())).slice(0, 20)],
      }
    }
    return { from: link.from + 2, options, validFor: (text: string) => /^[^\]\n|]*$/.test(text) && !parseDatePhrase(text, useStore.getState().settings.dayFirst) }
  }
  // On a task: "@repeat(" offers the common rules, "@remind(" a day and time in words.
  const detail = ctx.matchBefore(/@(repeat|remind)\([\w ,./:&-]*$/)
  if (detail && (capture || TASK_LINE.test(ctx.state.doc.lineAt(detail.from).text))) {
    const remind = detail.text.startsWith('@remind')
    const start = detail.from + 8
    const typed = ctx.state.sliceDoc(start, ctx.pos).trim()
    const apply = (value: string) => (view: EditorView, _c: unknown, from: number, to: number) => {
      const close = view.state.sliceDoc(to, to + 1) !== ')' ? ')' : ''
      view.dispatch({ changes: { from, to, insert: value + close }, selection: { anchor: from + value.length + 1 } })
    }
    const dayFirst = useStore.getState().settings.dayFirst
    if (remind) {
      const phrases = ['today 17:00', 'tomorrow 9:00', 'monday 9:00', 'friday 9:00', 'next monday 9:00']
      const options: Completion[] = []
      const exact = typed ? parseRemind(typed, dayFirst) : null
      if (exact) options.push({ label: typed, detail: `${longDate(exact.slice(0, 10))}, ${exact.slice(11)}`, type: 'daily', boost: 5, apply: apply(exact) })
      for (const p of phrases.filter((x) => x.startsWith(typed.toLowerCase()))) {
        const at = parseRemind(p, dayFirst)
        if (at && at !== exact) options.push({ label: p, detail: `${longDate(at.slice(0, 10))}, ${at.slice(11)}`, type: 'daily', apply: apply(at) })
      }
      if (options.length) return { from: start, filter: false, options }
      return null
    }
    const rules: [string, string][] = [
      ['daily', 'Every day'], ['weekdays', 'Monday to Friday'], ['weekly', 'Every week, on the same day'], ['every 2 weeks', 'Every other week'],
      ['monthly', 'Every month, on the same date'], ['yearly', 'Every year'], ['every monday', 'Name the days: mon, thu'], ['3 days after done', 'Counted from the day it is ticked'],
    ]
    const options: Completion[] = rules.filter(([r]) => !typed || r.startsWith(typed.toLowerCase())).map(([r, d], i) => ({ label: r, detail: d, boost: -i, apply: apply(r) }))
    if (typed && parseRepeat(typed) && !rules.some(([r]) => r === typed.toLowerCase())) options.unshift({ label: typed, detail: 'Repeats', boost: 5, apply: apply(typed) })
    if (options.length) return { from: start, filter: false, options }
    return null
  }
  // On a task: ">fri" plans it for a day and "@due(fri" sets the deadline; any date phrase works.
  const when = ctx.matchBefore(/(?:(?<=\s)>|@due\()[\w ./-]*$/)
  if (when && (capture || TASK_LINE.test(ctx.state.doc.lineAt(when.from).text))) {
    const start = when.from + (when.text.startsWith('>') ? 1 : 5)
    const typed = ctx.state.sliceDoc(start, ctx.pos)
    const due = !when.text.startsWith('>')
    const dayFirst = useStore.getState().settings.dayFirst
    const apply = (date: string) => (view: EditorView, _c: unknown, from: number, to: number) => {
      const close = due && view.state.sliceDoc(to, to + 1) !== ')' ? ')' : ''
      const skip = due && !close ? 1 : 0
      view.dispatch({ changes: { from, to, insert: date + close }, selection: { anchor: from + date.length + close.length + skip } })
    }
    const phrases = ['today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'next week', 'next month']
    const exact = parseDatePhrase(typed, dayFirst)
    const options: Completion[] = phrases
      .filter((p) => p.startsWith(typed.trim().toLowerCase()) && parseDatePhrase(p, dayFirst) !== exact)
      .map((p, i) => ({ label: p, detail: longDate(parseDatePhrase(p, dayFirst)!), type: 'daily', boost: -i, apply: apply(parseDatePhrase(p, dayFirst)!) }))
    if (exact && exact !== typed.trim()) options.unshift({ label: typed.trim() || exact, detail: longDate(exact), type: 'daily', boost: 5, apply: apply(exact) })
    // ">someday" parks the task instead of giving it a day.
    if (!due && typed.trim() && 'someday'.startsWith(typed.trim().toLowerCase()) && typed.trim().toLowerCase() !== 'someday')
      options.push({ label: 'someday', detail: 'Out of Today, Upcoming and Anytime', type: 'daily', apply: apply('someday') })
    if (options.length) return { from: start, filter: false, options }
  }
  // "P" after a space offers the three priorities; only in the capture box, where it cannot get in the way of writing.
  const pri = capture && ctx.matchBefore(/(?<=\s)P[1-3]?$/)
  if (pri) {
    const apply = (label: string) => (view: EditorView, _c: unknown, from: number, to: number) => {
      const space = view.state.sliceDoc(to, to + 1) === ' ' ? '' : ' '
      view.dispatch({ changes: { from, to, insert: label + space }, selection: { anchor: from + label.length + 1 } })
    }
    return { from: pri.from, options: ['High', 'Medium', 'Low'].map((name, i) => ({ label: `P${i + 1}`, detail: `${name} priority`, apply: apply(`P${i + 1}`) })), validFor: /^P[1-3]?$/ }
  }
  const block = !capture && taskBlockCompletions(ctx)
  if (block !== false) return block
  const slash = !capture && slashCommands(ctx)
  if (slash) return slash
  const tag = ctx.matchBefore(/(?<![\w&])#[\w/-]*/)
  if (tag && (tag.to - tag.from > 1 || ctx.explicit)) {
    // A "#" at the start of a line is a heading, not a tag.
    if (!capture && ctx.state.doc.lineAt(tag.from).from === tag.from) return null
    return {
      from: tag.from + 1,
      options: tagCounts(useStore.getState().notes).map(([label, n]) => ({ label, detail: String(n) })),
      validFor: /^[\w/-]*$/,
    }
  }
  return null
}

/** Markers that ⌘B, ⌘I and the Format menu toggle: the syntax node they make, and the name of its mark nodes. */
const TOGGLES: Record<string, [node: string, mark: string]> = {
  '**': ['StrongEmphasis', 'EmphasisMark'],
  '*': ['Emphasis', 'EmphasisMark'],
  '~~': ['Strikethrough', 'StrikethroughMark'],
  '==': ['Highlight', 'HighlightMark'],
  '`': ['InlineCode', 'CodeMark'],
}

/**
 * Take the style off when the selection, or with nothing selected the cursor, is inside text that already has it:
 * the marks at both ends of that stretch go, whatever the selection covered. False if it does not have the style.
 */
function unwrapStyle(view: EditorView, before: string): boolean {
  const kind = TOGGLES[before]
  if (!kind) return false
  const { from, to, empty } = view.state.selection.main
  const tree = syntaxTree(view.state)
  for (const side of [1, -1] as const) {
    for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(from, side); n; n = n.parent) {
      if (n.name !== kind[0]) continue
      // A cursor just outside the marks is not in the styled text; a selection may take them in.
      const inside = empty ? n.from < from && from < n.to : n.from <= from && to <= n.to
      const open = n.firstChild
      const close = n.lastChild
      if (!inside || !open || !close || open === close || open.name !== kind[1] || close.name !== kind[1]) continue
      const changes = view.state.changes([
        { from: open.from, to: open.to },
        { from: close.from, to: close.to },
      ])
      const sel = view.state.selection.main
      view.dispatch({
        changes,
        selection: { anchor: changes.mapPos(sel.anchor, 1), head: changes.mapPos(sel.head, -1) },
        scrollIntoView: true,
        userEvent: 'input',
      })
      view.focus()
      return true
    }
  }
  return false
}

function wrapSelection(view: EditorView, before: string, after = before, fallback = '') {
  if (unwrapStyle(view, before)) return true
  let { from, to } = view.state.selection.main
  // Spaces and line ends at either end of the selection stay outside the markers: `**word **` is not bold.
  const raw = view.state.sliceDoc(from, to)
  if (raw.trim()) {
    from += raw.length - raw.trimStart().length
    to -= raw.length - raw.trimEnd().length
  }
  const selected = view.state.sliceDoc(from, to) || fallback
  view.dispatch({
    changes: { from, to, insert: before + selected + after },
    selection: { anchor: from + before.length, head: from + before.length + selected.length },
    scrollIntoView: true,
  })
  view.focus()
  return true
}

/**
 * The spaces that put a new line inside the list item the line at `pos` belongs to: the item's own indent plus its
 * marker and the space after it. Empty when not in a list.
 */
function listIndent(state: EditorState, pos: number): string {
  const doc = state.doc
  const line = doc.lineAt(pos)
  const at = line.from + (/^\s*/.exec(line.text)?.[0].length ?? 0)
  for (let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
    if (node.name === 'Blockquote') return ''
    if (node.name !== 'ListItem') continue
    const mark = node.getChild('ListMark')
    if (!mark) return ''
    const markLine = doc.lineAt(mark.from)
    const before = mark.from - markLine.from
    const spaces = doc.sliceString(mark.to, Math.min(markLine.to, mark.to + 4)).match(/^ */)![0].length || 1
    return ' '.repeat(before + (mark.to - mark.from) + Math.min(spaces, 4))
  }
  return ''
}

async function uploadInto(view: EditorView, files: File[], pos?: number, pasted = false) {
  for (const file of files) {
    try {
      const s = useStore.getState()
      // The note this editor belongs to, for naming pasted images after it.
      const inSide = view.dom.closest<HTMLElement>('[data-pane]')?.dataset.pane === 'side'
      const note = inSide ? s.notes[s.side || ''] : s.route.name === 'note' ? s.notes[s.route.id] : s.route.name === 'journal' ? s.notes[s.journalNote || ''] : undefined
      const md = await uploadAsMarkdown(file, { pasted, actualSize: s.settings.imageActualSize, noteTitle: s.settings.imageNoteName ? note?.title : undefined })
      const at = pos ?? view.state.selection.main.head
      const line = view.state.doc.lineAt(at)
      // Pasted at the end of a line in a list, the file goes on a line of its own indented to that item's text,
      // so it belongs to the item. On an empty line it goes where the cursor is: that is how a list is left.
      const indent = line.text.trim() && at === line.to ? listIndent(view.state, line.from) : ''
      const lead = line.text.trim() && at === line.to ? '\n' + indent : ''
      // No blank line after it in a list: that would space the whole list out.
      const insert = lead + md + (indent ? '' : '\n')
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } })
      pos = at + insert.length
    } catch {
      toast(`Could not attach ${file.name}`)
    }
  }
}

/** The first and last line (0-based) of the selection. */
function selectedLines(view: EditorView): [number, number] {
  const sel = view.state.selection.main
  return [view.state.doc.lineAt(sel.from).number - 1, view.state.doc.lineAt(sel.to).number - 1]
}

export const Editor = forwardRef<EditorHandle, Props>(function Editor({ value, onChange, onFollowLink, autoFocus, live, spellcheck, autoPair = true, lineNumbers: showLineNumbers, foldKey, onSelection }, ref) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const peekTimer = useRef<number | undefined>(undefined)
  const cb = useRef({ onChange, onFollowLink, onSelection })
  cb.current = { onChange, onFollowLink, onSelection }

  // ----- incremental search (Ctrl-S / Ctrl-R) -----
  const [isearch, setIsearch] = useState<null | { query: string; index: number; count: number; back: boolean; wrapped: boolean }>(null)
  const [barBox, setBarBox] = useState({ left: 0, width: 0, bottom: 0 })
  const session = useRef<null | { anchor: number; head: number; top: number; matches: Match[]; index: number; query: string; back: boolean }>(null)
  const lastQuery = useRef('')
  const searchInput = useRef<HTMLInputElement>(null)
  const scroller = () => host.current?.closest<HTMLElement>('.note-scroll') ?? null

  function searchFor(query: string, back: boolean, step: 'type' | 'next' | 'prev') {
    const view = viewRef.current
    const s = session.current
    if (!view || !s) return
    const matches = findMatches(view.state.doc.toString(), query)
    let index = -1
    let wrapped = false
    if (matches.length) {
      if (step === 'type' || s.index < 0 || query !== s.query) {
        // Start from where the cursor was when the search began.
        index = back ? matches.map((m) => m.from < s.head).lastIndexOf(true) : matches.findIndex((m) => m.from >= s.head)
        if (index < 0) {
          index = back ? matches.length - 1 : 0
          wrapped = true
        }
      } else {
        index = (s.index + (step === 'next' ? 1 : -1) + matches.length) % matches.length
        wrapped = step === 'next' ? index <= s.index : index >= s.index
      }
    }
    Object.assign(s, { matches, index, query, back })
    const hit = matches[index]
    view.dispatch({
      effects: [setMatches.of({ matches, current: index }), ...(hit ? [EditorView.scrollIntoView(hit.from, { y: 'center' })] : [])],
      selection: hit ? { anchor: hit.from, head: hit.to } : undefined,
    })
    setIsearch({ query, index, count: matches.length, back, wrapped })
  }

  function startSearch(back: boolean) {
    const view = viewRef.current
    if (!view) return
    if (session.current) {
      // Already searching: Ctrl-S / Ctrl-R step through matches. With an empty box they recall the last search.
      const s = session.current
      if (!s.query && lastQuery.current) searchFor(lastQuery.current, back, 'type')
      else searchFor(s.query, back, back ? 'prev' : 'next')
      return
    }
    const box = scroller()?.getBoundingClientRect()
    const sel = view.state.selection.main
    session.current = { anchor: sel.anchor, head: sel.head, top: scroller()?.scrollTop ?? 0, matches: [], index: -1, query: '', back }
    // Show the box and move focus to it before this key press finishes, so the very next key lands in it.
    flushSync(() => {
      if (box) setBarBox({ left: box.left, width: box.width, bottom: window.innerHeight - box.bottom })
      setIsearch({ query: '', index: -1, count: 0, back, wrapped: false })
    })
    searchInput.current?.focus()
  }

  function endSearch(accept: boolean) {
    const view = viewRef.current
    const s = session.current
    session.current = null
    setIsearch(null)
    if (!view || !s) return
    const hit = s.matches[s.index]
    if (accept && hit) {
      lastQuery.current = s.query
      // Like Emacs: the cursor lands after the match going forward, before it going backward.
      view.dispatch({ effects: setMatches.of(null), selection: { anchor: s.back ? hit.from : hit.to }, scrollIntoView: true })
    } else {
      view.dispatch({ effects: setMatches.of(null), selection: { anchor: s.anchor, head: s.head } })
      if (!accept) requestAnimationFrame(() => scroller()?.scrollTo({ top: s.top }))
    }
    view.focus()
  }

  useEffect(() => {
    // With two notes side by side, only the one in the active pane responds.
    const onSearch = (e: Event) => {
      const mine = host.current?.closest<HTMLElement>('[data-pane]')?.dataset.pane || 'main'
      if (mine === useStore.getState().activePane) startSearch((e as CustomEvent<string>).detail === 'back')
    }
    window.addEventListener('margin:isearch', onSearch)
    return () => window.removeEventListener('margin:isearch', onSearch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          drawSelection(),
          dropCursor(),
          highlightSpecialChars(),
          indentOnInput(),
          autoPair ? closeBrackets() : [],
          showLineNumbers && !live ? lineNumbers() : [],
          EditorView.contentAttributes.of({ spellcheck: spellcheck ? 'true' : 'false', autocorrect: spellcheck ? 'on' : 'off' }),
          EditorView.lineWrapping,
          flashField,
          markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [foldOnlySectionsAndLists, HighlightSyntax] }),
          folding(foldKey),
          editorNote.of(foldKey ?? ''),
          taskDragEditor,
          syntaxHighlighting(highlight),
          marks,
          isearchHighlight,
          live ? livePreview((target, side, anchor) => cb.current.onFollowLink(target, side, anchor)) : [],
          EditorView.editorAttributes.of({ class: live ? 'cm-live' : 'cm-source' }),
          search({ top: true }),
          autocompletion({ override: [completions], icons: false }),
          placeholder('Start writing, or type [[ to link a note…'),
          keymap.of([
            // In a list these move the item with its sub-items; elsewhere the editor's own line move applies.
            // They come first so they win over the built-in line move.
            { key: 'Alt-ArrowUp', run: (v) => moveListItem(v, -1) },
            { key: 'Alt-ArrowDown', run: (v) => moveListItem(v, 1) },
            { mac: 'Ctrl-a', run: (v) => smartLineStart(v, false), shift: (v) => smartLineStart(v, true) },
            { key: 'Mod-b', run: (v) => wrapSelection(v, '**', '**', 'bold') },
            { key: 'Mod-i', run: (v) => wrapSelection(v, '*', '*', 'italic') },
            { key: 'Mod-Shift-k', run: (v) => wrapSelection(v, '[[', ']]') },
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...historyKeymap,
            ...searchKeymap,
            ...defaultKeymap.filter((k) => k.key !== 'Mod-Enter' && k.key !== 'Mod-/'),
            // On a heading line, Tab and ⇧Tab cycle folding as in org-mode (a setting); elsewhere they nest list items.
            { key: 'Tab', run: (v) => (useStore.getState().settings.headingTabFold !== false && cycleSection(v)) || shiftListItem(v, 1) },
            { key: 'Shift-Tab', run: (v) => (useStore.getState().settings.headingTabFold !== false && cycleNote(v)) || shiftListItem(v, -1) },
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            // A change that came from the note (saved elsewhere, or edited on disk) is not reported back: the note
            // already has it, and saving it again would race the next save made outside the editor.
            if (u.docChanged && !u.transactions.some((tr) => tr.annotation(externalChange))) cb.current.onChange(u.state.doc.toString())
            if (u.selectionSet && cb.current.onSelection) {
              const sel = u.state.selection.main
              cb.current.onSelection(sel.empty ? '' : u.state.sliceDoc(sel.from, sel.to))
            }
          }),
          EditorView.domEventHandlers({
            paste(e, v) {
              const files = [...(e.clipboardData?.files ?? [])]
              // A web address pasted over selected words turns them into a link to it.
              const pasted = e.clipboardData?.getData('text/plain').trim() ?? ''
              const sel = v.state.selection.main
              if (!files.length && !sel.empty && WEB_URL.test(pasted)) {
                const words = v.state.sliceDoc(sel.from, sel.to)
                let inCode = false
                for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(v.state).resolveInner(sel.from, 1); n; n = n.parent) if (/Code|URL|Link|Image/.test(n.name)) inCode = true
                // Not when the selection is itself an address (that is replacing one link with another), spans lines, or sits in code or a link.
                if (!WEB_URL.test(words.trim()) && !words.includes('\n') && words.trim() && !inCode) {
                  e.preventDefault()
                  const insert = `[${words}](${pasted})`
                  v.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, userEvent: 'input.paste', scrollIntoView: true })
                  return true
                }
              }
              // Cells copied from a spreadsheet (or a table from a web page) become a markdown table.
              // A spreadsheet also puts a picture of the cells on the clipboard, so this comes before files.
              const cells = cellsFromClipboard(e.clipboardData?.getData('text/html') ?? '', e.clipboardData?.getData('text/plain') ?? '')
              if (cells) {
                let inCode = false
                for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(v.state).resolveInner(sel.from, -1); n; n = n.parent) if (/Code/.test(n.name)) inCode = true
                if (!inCode) {
                  e.preventDefault()
                  const table = serializeTable(tableFromCells(cells))
                  // A table needs an empty line above and below to be read as one.
                  const before = v.state.sliceDoc(Math.max(0, sel.from - 2), sel.from)
                  const after = v.state.sliceDoc(sel.to, Math.min(v.state.doc.length, sel.to + 2))
                  const lead = sel.from === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
                  const trail = after.startsWith('\n\n') ? '' : after.startsWith('\n') || sel.to === v.state.doc.length ? '\n' : '\n\n'
                  const insert = lead + table + trail
                  v.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, userEvent: 'input.paste', scrollIntoView: true })
                  return true
                }
              }
              if (!files.length) return false
              e.preventDefault()
              uploadInto(v, files, undefined, true)
              return true
            },
            drop(e, v) {
              const files = [...(e.dataTransfer?.files ?? [])]
              if (!files.length) return false
              e.preventDefault()
              uploadInto(v, files, v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? undefined)
              return true
            },
            mousedown(e, v) {
              // A rendered link opens on a plain click. Once the cursor is on its line (so the markdown is
              // showing), clicks place the cursor instead, and ⌘-click opens.
              const rendered = e.button === 0 ? (e.target as HTMLElement).closest<HTMLElement>('[data-href]') : null
              if (rendered) {
                const at = v.posAtDOM(rendered)
                const editing = v.hasFocus && v.state.doc.lineAt(v.state.selection.main.head).number === v.state.doc.lineAt(at).number
                if (!editing || e.metaKey || e.ctrlKey) {
                  e.preventDefault()
                  window.open(linkHref(rendered.dataset.href || ''), '_blank', 'noopener')
                  return true
                }
              }
              if (!(e.metaKey || e.ctrlKey)) return false
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY })
              if (pos == null) return false
              const line = v.state.doc.lineAt(pos)
              for (const m of line.text.matchAll(/\[\[([^\]\n|#]+)(?:#([^\]\n|]*))?[^\]\n]*\]\]/g)) {
                const start = line.from + m.index!
                if (pos >= start && pos <= start + m[0].length) {
                  e.preventDefault()
                  cb.current.onFollowLink(m[1].trim(), false, m[2] || '')
                  return true
                }
              }
              // ⌘-click a markdown link to open it.
              for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(v.state).resolveInner(pos, 1); n; n = n.parent) {
                const url = n.name === 'Link' ? n.getChild('URL') : n.name === 'URL' ? n : null
                if (!url) continue
                const href = v.state.sliceDoc(url.from, url.to)
                e.preventDefault()
                window.open(linkHref(href), '_blank', 'noopener')
                return true
              }
              return false
            },
          }),
        ],
      }),
    })
    viewRef.current = view
    if (foldKey) restoreFolds(view, foldKey)
    if (autoFocus) view.focus()
    return () => view.destroy()
    // The editor is created once per mounted note; value changes are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Sync changes that did not come from typing (version restore, file edited on disk, task toggles).
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      // Only what differs is replaced, so the cursor stays on its line (say, a task ticked while the triage
      // program rewrote lines above it) and the folds mostly survive; fold again what was folded anyway.
      view.dispatch({ changes: textChanges(current, value), annotations: externalChange.of(true) })
      if (foldKey) restoreFolds(view, foldKey)
    }
  }, [value])

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    insert(text) {
      const view = viewRef.current
      if (!view) return
      const { from, to } = view.state.selection.main
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true })
      view.focus()
    },
    wrap(before, after, fallback) {
      if (viewRef.current) wrapSelection(viewRef.current, before, after, fallback)
    },
    taskMove(pick) {
      const view = viewRef.current
      if (!view) return
      const [from, to] = selectedLines(view)
      moveTaskFromEditor(view.state.facet(editorNote), view.state.doc.toString(), from, to, pick)
    },
    taskToDay() {
      const view = viewRef.current
      if (!view) return
      const noteId = view.state.facet(editorNote)
      const note = useStore.getState().notes[noteId]
      const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1
      // The note in the store holds what is typed, so its tasks' lines match the editor's.
      const task = note && tasksOf(note).find((t) => t.line === line)
      if (!task) return void toast('The cursor is not on a task')
      const at = view.coordsAtPos(view.state.selection.main.head) ?? view.contentDOM.getBoundingClientRect()
      const anchor = { getBoundingClientRect: () => ({ left: at.left, right: at.left, top: at.top, bottom: at.bottom }) } as unknown as EventTarget
      pickDayFor({ currentTarget: anchor }, task)
    },
    taskEdit(kind) {
      const view = viewRef.current
      if (!view) return
      // In the triage note, through the Triage path (a fresh read, one line changed), never a save of the whole note.
      const noteId = view.state.facet(editorNote)
      if (kind === 'today') {
        const [from, to] = selectedLines(view)
        if (triageKey(noteId, view.state.doc.toString(), from, to, 'today')) return
      }
      /** Rewrite the details of the task on a line; false if the line is not a task. */
      const rewrite = (lineNo: number, change: (raw: string) => string) => {
        const line = view.state.doc.line(lineNo)
        const m = TASK_LINE.exec(line.text)
        if (!m) return false
        const from = line.from + m[1].length + 1 + m[3].length
        const next = change(m[4])
        if (next !== m[4]) view.dispatch({ changes: { from, to: line.to, insert: next }, userEvent: 'input' })
        return true
      }
      const sel = view.state.selection.main
      const first = view.state.doc.lineAt(sel.from).number
      const last = view.state.doc.lineAt(sel.to).number
      if (kind === 'today' || kind === 'priority') {
        // These apply to every task in the selection. Priority steps P1, P2, P3, none.
        let any = false
        for (let n = first; n <= last; n++) {
          const done = rewrite(n, (raw) => {
            if (kind === 'today') return withDetails(raw, { scheduled: today() })
            const p = parseTaskText(raw).priority
            return withDetails(raw, { priority: p === 0 ? 3 : p - 1 })
          })
          any = any || done
        }
        if (!any) toast('The cursor is not on a task')
        return
      }
      const head = view.state.doc.lineAt(sel.head)
      const m = TASK_LINE.exec(head.text)
      if (!m) return void toast('The cursor is not on a task')
      const triageTask = isTriageNote(noteId) ? triageTasksAt(view.state.doc.toString(), head.number - 1, head.number - 1).find((t) => t.line === head.number - 1) : undefined
      const now = parseTaskText(m[4])
      const planning = kind === 'when'
      // The calendar opens just under the cursor.
      const at = view.coordsAtPos(sel.head) ?? view.contentDOM.getBoundingClientRect()
      const anchor = { getBoundingClientRect: () => ({ left: at.left, right: at.left, top: at.top, bottom: at.bottom }) } as unknown as EventTarget
      openDatePicker({ currentTarget: anchor }, {
        title: planning ? 'When' : 'Due date',
        value: planning ? now.scheduled : now.due,
        removeLabel: !planning ? 'Remove due date' : now.someday ? 'Take out of Someday' : 'Remove planned day',
        someday: planning ? (now.someday ? 'on' : 'off') : undefined,
        onPick: (date) => {
          if (triageTask) void triageAct(triageTask, planning ? (date === 'someday' ? { kind: 'planned', date: null, someday: true } : { kind: 'planned', date }) : { kind: 'due', date })
          else rewrite(head.number, (raw) => withDetails(raw, planning ? (date === 'someday' ? { someday: true } : { scheduled: date }) : { due: date }))
          view.focus()
        },
      })
    },
    blockLink(title) {
      const view = viewRef.current
      if (!view) return null
      const line = view.state.doc.lineAt(view.state.selection.main.head)
      if (!line.text.trim()) return null
      const heading = headingText(line.text)
      if (heading !== null && heading.trim()) return `[[${title}#${heading.trim()}]]`
      let id = blockIdOf(line.text)
      if (!id) {
        id = newBlockId()
        const end = line.from + line.text.trimEnd().length
        view.dispatch({ changes: { from: end, to: line.to, insert: ` ^${id}` } })
      }
      return `[[${title}#^${id}]]`
    },
    find() {
      const view = viewRef.current
      if (!view) return
      view.focus()
      openSearchPanel(view)
    },
    toggleDone() {
      const view = viewRef.current
      if (!view) return
      const [from, to] = selectedLines(view)
      if (triageKey(view.state.facet(editorNote), view.state.doc.toString(), from, to, 'done')) return
      if (!toggleDone(view, useStore.getState().settings.logCompletion)) toast('The cursor is not on a task')
    },
    toggleCancel() {
      const view = viewRef.current
      if (!view) return
      const [from, to] = selectedLines(view)
      if (triageKey(view.state.facet(editorNote), view.state.doc.toString(), from, to, 'cancel')) return
      if (!toggleCancel(view, useStore.getState().settings.logCompletion)) toast('The cursor is not on a task')
    },
    toggleList(kind) {
      if (viewRef.current) toggleList(viewRef.current, kind)
    },
    insertLink() {
      const view = viewRef.current
      if (!view) return
      const { from, to } = view.state.selection.main
      const selected = view.state.sliceDoc(from, to)
      // Nothing selected: [|](). A web address selected: [|](address). Words selected: [words](|).
      const isUrl = WEB_URL.test(selected.trim())
      const insert = !selected ? '[]()' : isUrl ? `[](${selected.trim()})` : `[${selected}]()`
      const anchor = !selected || isUrl ? from + 1 : from + insert.length - 1
      view.dispatch({ changes: { from, to, insert }, selection: { anchor }, scrollIntoView: true })
      view.focus()
    },
    prefixLines(prefix) {
      const view = viewRef.current
      if (!view) return
      const { from, to } = view.state.selection.main
      const first = view.state.doc.lineAt(from).number
      const last = view.state.doc.lineAt(to).number
      const changes = []
      for (let n = first; n <= last; n++) {
        const line = view.state.doc.line(n)
        const existing = /^(#{1,6}\s|>\s|[-*+]\s(\[[ xX]\]\s)?|\d+\.\s)/.exec(line.text)
        if (existing && existing[0] === prefix) changes.push({ from: line.from, to: line.from + prefix.length, insert: '' })
        else changes.push({ from: line.from, to: line.from + (existing ? existing[0].length : 0), insert: prefix })
      }
      view.dispatch({ changes })
      view.focus()
    },
    reveal(from, to) {
      const view = viewRef.current
      if (!view) return
      const end = Math.min(to, view.state.doc.length)
      const start = Math.min(from, end)
      view.dispatch({ selection: { anchor: start, head: end }, effects: EditorView.scrollIntoView(start, { y: 'center' }) })
      view.focus()
      // Images, tables and a pane that has only just opened change the layout after the first scroll,
      // so scroll again once things have settled, unless the cursor has been moved since.
      const settle = (_again: boolean) => {
        if (viewRef.current !== view) return
        const sel = view.state.selection.main
        if (sel.from !== start || sel.to !== end) return
        view.dispatch({ effects: EditorView.scrollIntoView(start, { y: 'center' }) })
      }
      // Briefly light up the line, so it is obvious where the jump landed.
      view.dispatch({ effects: flashLine.of(start) })
      setTimeout(() => viewRef.current === view && view.dispatch({ effects: flashLine.of(null) }), 1700)
      setTimeout(() => settle(true), 120)
      setTimeout(() => settle(false), 450)
      setTimeout(() => settle(false), 1000)
    },
    peek(pos) {
      const view = viewRef.current
      if (!view) return
      const at = Math.min(pos, view.state.doc.length)
      // The caret goes to the end of that line too, without taking the keyboard, so switching to this pane (⌃Tab)
      // lands on the task, ready to type on the next line.
      const end = view.state.doc.lineAt(at).to
      view.dispatch({ selection: { anchor: end }, effects: [EditorView.scrollIntoView(at, { y: 'center' }), flashLine.of(at)] })
      clearTimeout(peekTimer.current)
      peekTimer.current = window.setTimeout(() => viewRef.current === view && view.dispatch({ effects: flashLine.of(null) }), 1700)
    },
    scrollToLine(line) {
      const view = viewRef.current
      if (!view) return
      const pos = view.state.doc.line(Math.min(line + 1, view.state.doc.lines)).from
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 80 }) })
      view.focus()
    },
    upload(files) {
      if (viewRef.current) uploadInto(viewRef.current, files)
    },
    selection() {
      const view = viewRef.current
      if (!view) return null
      const sel = view.state.selection.main
      return { from: sel.from, to: sel.to, line: view.state.doc.lineAt(sel.head).number - 1 }
    },
    fold(kind) {
      const view = viewRef.current
      if (!view) return
      if (kind === 'foldBelow') {
        if (!foldBelowHere(view)) toast('Nothing to fold by level: put the cursor on a heading, or in a section under one')
      } else if (kind === 'level1' || kind === 'level2' || kind === 'level3') {
        if (!foldToLevel(view, Number(kind.slice(5)))) toast('This note has no headings to fold by level')
      } else if (!foldCommand(view, kind) && (kind === 'toggle' || kind === 'fold')) toast('Nothing to fold here: put the cursor on a heading or a list item with lines under it')
      view.focus()
    },
  }))

  return (
    <>
      <div className="editor" ref={host} />
      {isearch &&
        createPortal(
          <div className="isearch" style={{ left: barBox.left, width: barBox.width, bottom: barBox.bottom }}>
            <div className={isearch.query && !isearch.count ? 'isearch-bar failed' : 'isearch-bar'}>
              <Search size={14} />
              <span className="isearch-label">{isearch.back ? 'Search backward' : 'Search'}</span>
              <input
                ref={searchInput}
                autoFocus
                value={isearch.query}
                spellCheck={false}
                placeholder={lastQuery.current ? `Type to search, or ⌃S for “${lastQuery.current}”` : 'Type to search this note'}
                onChange={(e) => searchFor(e.target.value, isearch.back, 'type')}
                onBlur={() => session.current && endSearch(true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.preventDefault(), endSearch(true))
                  else if (e.key === 'Escape' || (e.ctrlKey && e.key === 'g')) (e.preventDefault(), e.stopPropagation(), endSearch(false))
                  else if (e.key === 'ArrowDown') (e.preventDefault(), searchFor(isearch.query, false, 'next'))
                  else if (e.key === 'ArrowUp') (e.preventDefault(), searchFor(isearch.query, true, 'prev'))
                }}
              />
              <span className="isearch-count">
                {!isearch.query ? '' : isearch.count ? `${isearch.index + 1} of ${isearch.count}${isearch.wrapped ? ' · wrapped' : ''}` : 'No matches'}
              </span>
              <button className="icon-btn xs" title="Previous match  ⌃R" onMouseDown={(e) => (e.preventDefault(), searchFor(isearch.query, true, 'prev'))}>
                <ChevronUp size={14} />
              </button>
              <button className="icon-btn xs" title="Next match  ⌃S" onMouseDown={(e) => (e.preventDefault(), searchFor(isearch.query, false, 'next'))}>
                <ChevronDown size={14} />
              </button>
              <button className="icon-btn xs" title="Cancel  Esc" onMouseDown={(e) => (e.preventDefault(), endSearch(false))}>
                <X size={13} />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
})
