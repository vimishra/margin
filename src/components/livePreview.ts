// Live preview for the editor: markdown is rendered in place, and the raw syntax
// is only shown for the line (or the formula, link, table) the cursor is in.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { BLOCK_ID, blocksOf } from '../lib/blocks'
import { CALLOUT_LINE, callout } from '../lib/callouts'
import { type EditorState, type Extension, type Range, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import katex from 'katex'
import { fileUrl } from '../lib/markdown'
import { TableWidget, parseTable, tableActions } from './tableWidget'
import { isearchState, setMatches } from './isearch'
import { resolver } from '../lib/links'
import { ui, useStore } from '../store'
import { TASK_LINE, TASK_TOKENS, lineDoneChanges, shortDate } from '../lib/tasks'
import { shortLinkHref, shortLinkPattern, shortLinks } from '../lib/shortlinks'
import { today } from '../lib/util'
import { dispatchTick, editorNote } from './lists'
import { triageKey } from '../triageEditor'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TaskBlock } from './TaskBlock'

const setFocus = StateEffect.define<boolean>()
const focusField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFocus)) value = e.value
    return value
  },
})

/** The table currently shown as markdown source (after "Edit markdown"), tracked through edits. */
const setRawTable = StateEffect.define<{ from: number; to: number } | null>()
const rawTable = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, tr) {
    if (value && tr.docChanged) value = { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) }
    for (const e of tr.effects) if (e.is(setRawTable)) value = e.value
    // Moving the cursor out of the table turns it back into a table.
    if (value && (tr.selection || tr.docChanged)) {
      const head = tr.state.selection.main.head
      if (head < value.from || head > value.to) value = null
    }
    return value
  },
})

tableActions.editRaw = (view, from, to) => {
  view.dispatch({ effects: setRawTable.of({ from, to }), selection: { anchor: from } })
  view.focus()
}

class TableDoneWidget extends WidgetType {
  toDOM(view: EditorView) {
    const button = document.createElement('button')
    button.className = 'cm-table-done'
    button.textContent = 'Done'
    button.title = 'Show as a table again'
    button.addEventListener('mousedown', (e) => {
      e.preventDefault()
      view.dispatch({ effects: setRawTable.of(null) })
    })
    return button
  }
  ignoreEvent() {
    return true
  }
}

/** A ```tasks block shown as its live list of tasks. Its pencil button, or moving the cursor onto it, shows the filter. */
const taskBlockRoots = new WeakMap<HTMLElement, Root>()
class TaskBlockWidget extends WidgetType {
  constructor(readonly query: string) {
    super()
  }
  eq(other: TaskBlockWidget) {
    return other.query === this.query
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div')
    dom.className = 'cm-task-block'
    const root = createRoot(dom)
    // The filter is on the line after the opening fence.
    const edit = () => {
      const line = view.state.doc.lineAt(view.posAtDOM(dom))
      const target = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1) : line
      view.dispatch({ selection: { anchor: target.to }, scrollIntoView: true })
      view.focus()
    }
    root.render(createElement(TaskBlock, { source: this.query, onEdit: edit }))
    taskBlockRoots.set(dom, root)
    return dom
  }
  destroy(dom: HTMLElement) {
    const root = taskBlockRoots.get(dom)
    // Unmounting while React is rendering warns; do it just after.
    if (root) setTimeout(() => root.unmount())
  }
  get estimatedHeight() {
    return 120
  }
  ignoreEvent() {
    return true
  }
}

const mathCache = new Map<string, string>()
function mathHtml(tex: string, display: boolean): string {
  const key = (display ? 'D' : 'I') + tex
  let html = mathCache.get(key)
  if (html === undefined) {
    try {
      html = katex.renderToString(tex, { displayMode: display, throwOnError: false })
    } catch {
      html = ''
    }
    if (mathCache.size > 2000) mathCache.clear()
    mathCache.set(key, html)
  }
  return html
}

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean, readonly block: boolean) {
    super()
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display && other.block === this.block
  }
  toDOM() {
    const el = document.createElement(this.block ? 'div' : 'span')
    el.className = this.display ? 'cm-math-block' : 'cm-math-inline'
    el.innerHTML = mathHtml(this.tex, this.display)
    return el
  }
  ignoreEvent() {
    return false
  }
}

/** A heading's # marks, drawn in the left margin where the line's own marks are hidden. */
class HashWidget extends WidgetType {
  constructor(readonly level: number) {
    super()
  }
  eq(other: HashWidget) {
    return other.level === this.level
  }
  toDOM() {
    // A zero-width box on the heading's baseline, with the marks hanging off to its left.
    const el = document.createElement('span')
    el.className = 'cm-heading-hash'
    el.setAttribute('aria-hidden', 'true')
    const marks = document.createElement('span')
    marks.textContent = '#'.repeat(this.level)
    el.append(marks)
    return el
  }
  ignoreEvent() {
    return false
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) {
    super()
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt
  }
  toDOM(view: EditorView) {
    const url = fileUrl(this.src)
    const wrap = document.createElement('span')
    const isPdf = /\.pdf($|[?#])/i.test(this.src)
    wrap.className = isPdf ? 'cm-embed cm-pdf' : 'cm-embed'

    if (isPdf) {
      const frame = document.createElement('iframe')
      frame.src = url
      frame.title = this.alt || 'PDF'
      wrap.append(frame)
    } else {
      const img = document.createElement('img')
      img.className = 'cm-image'
      img.src = url
      const width = /\|(\d+)$/.exec(this.alt)
      if (width) img.width = Number(width[1])
      img.alt = this.alt.replace(/\|\d+$/, '')
      img.title = 'Click to enlarge'
      img.addEventListener('click', () => ui({ lightbox: { src: url, alt: img.alt } }))
      wrap.append(img)
    }

    // Shows the markdown for this image, where its path and size can be changed.
    const edit = document.createElement('button')
    edit.className = 'cm-embed-edit'
    edit.textContent = 'Edit'
    edit.title = 'Edit the markdown for this ' + (isPdf ? 'PDF' : 'image')
    edit.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      view.dispatch({ selection: { anchor: view.posAtDOM(wrap) + 2 }, scrollIntoView: true })
      view.focus()
    })
    wrap.append(edit)
    return wrap
  }
  ignoreEvent() {
    return true
  }
}

class RuleWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-rule'
    return el
  }
  ignoreEvent() {
    return false
  }
}

/** Icons for the date pills, as in the Tasks view (Lucide's shapes, drawn in the text colour). */
const PILL_ICONS: Record<string, string> = {
  planned: '<path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4M8 2v4M3 10h5"/><path d="M17.5 17.5 16 16.3V14"/><circle cx="16" cy="16" r="6"/>',
  due: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01"/>',
  someday: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  done: '<path d="M20 6 9 17l-5-5"/>',
  cancelled: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m15 9-6 6M9 9l6 6"/>',
}

/**
 * A task's planned day, due date, Someday or done day, shown as a pill like the Tasks view's ("Due Tomorrow"); the
 * text it stands for (`>2026-11-28`, `@due(…)`, `@done(…)`) comes back when the cursor is on the line, to edit.
 */
class TaskDateWidget extends WidgetType {
  constructor(readonly kind: string, readonly label: string, readonly cls: string, readonly title: string) {
    super()
  }
  eq(o: TaskDateWidget) {
    return o.kind === this.kind && o.label === this.label && o.cls === this.cls
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = `${this.cls} cm-task-pill`
    el.title = this.title
    el.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PILL_ICONS[this.kind]}</svg>`
    el.append(this.label)
    return el
  }
  ignoreEvent() {
    return false
  }
}

class BulletWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-bullet'
    return el
  }
  ignoreEvent() {
    return false
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly cancelled = false) {
    super()
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.cancelled === this.cancelled
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = this.cancelled ? 'cm-checkbox box-cancelled' : 'cm-checkbox'
    box.checked = this.checked
    if (this.cancelled) box.title = 'Cancelled. Click to reopen.'
    box.addEventListener('mousedown', (e) => e.preventDefault())
    box.addEventListener('click', (e) => {
      e.preventDefault()
      const pos = view.posAtDOM(box)
      const text = view.state.sliceDoc(pos, pos + 3)
      if (!/^\[[ xX-]\]$/.test(text)) return
      // Ticking can also record the day at the end of the line.
      const line = view.state.doc.lineAt(pos)
      // In the triage note, through the Triage path: a fresh read, only this line changed.
      if (triageKey(view.state.facet(editorNote), view.state.doc.toString(), line.number - 1, line.number - 1, 'done')) return
      const edits = lineDoneChanges(line.text, text === '[ ]', useStore.getState().settings.logCompletion)
      // Ticked: a repeating task comes back, and the ticked one goes to the end of its list; one Undo for all of it.
      dispatchTick(view, edits ? edits.map((x) => ({ from: line.from + x.from, to: line.from + x.to, insert: x.insert })) : { from: pos, to: pos + 3, insert: text === '[ ]' ? '[x]' : '[ ]' }, [line.number], text === '[ ]')
    })
    return box
  }
  ignoreEvent() {
    return true
  }
}

class WikiWidget extends WidgetType {
  constructor(readonly target: string, readonly label: string, readonly exists: boolean, readonly follow: (t: string, side?: boolean, anchor?: string) => void, readonly found = false, readonly anchor = '') {
    super()
  }
  eq(other: WikiWidget) {
    return other.target === this.target && other.label === this.label && other.exists === this.exists && other.found === this.found && other.anchor === this.anchor
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-wikilink-pill' + (this.exists ? '' : ' missing') + (this.found ? ' cm-isearch' : '')
    el.textContent = this.label
    el.dataset.target = this.target
    el.title = this.exists ? `Open “${this.target}”  (⌘-click to open beside this note)` : `Create “${this.target}”`
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      this.follow(this.target, e.metaKey || e.altKey, this.anchor)
    })
    return el
  }
  ignoreEvent() {
    return true
  }
}

const hide = Decoration.replace({})

/** A footnote reference as a small raised number; clicking it moves the cursor to the footnote. */
class FootnoteRefWidget extends WidgetType {
  constructor(readonly n: string, readonly text: string, readonly at: number) {
    super()
  }
  eq(other: FootnoteRefWidget) {
    return other.n === this.n && other.text === this.text && other.at === this.at
  }
  toDOM(view: EditorView) {
    const el = document.createElement('sup')
    el.className = 'cm-footnote-ref'
    el.textContent = this.n
    el.title = this.text
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      if (this.at < 0) return
      view.dispatch({ selection: { anchor: view.state.doc.lineAt(this.at).to }, scrollIntoView: true })
      view.focus()
    })
    return el
  }
  ignoreEvent() {
    return true
  }
}

/** The number in front of a footnote's own line. */
class FootnoteLabelWidget extends WidgetType {
  constructor(readonly n: string) {
    super()
  }
  eq(other: FootnoteLabelWidget) {
    return other.n === this.n
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-footnote-label'
    el.textContent = this.n + '.'
    return el
  }
}

/** The default title of a callout that has none of its own ("Warning", "Tip"). */
class CalloutTitleWidget extends WidgetType {
  constructor(readonly title: string) {
    super()
  }
  eq(other: CalloutTitleWidget) {
    return other.title === this.title
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-callout-default-title'
    el.textContent = this.title
    return el
  }
}

/** "Note › the block's first words", for a [[Note#^id]] link. */
function blockLabel(target: string, id: string): string {
  const notes = useStore.getState().notes
  const note = notes[resolver(notes)(target) ?? '']
  const block = note && blocksOf(note.content).find((b) => b.id === id)
  if (!block) return target
  return `${target} › ${block.text.length > 32 ? block.text.slice(0, 32).trimEnd() + '…' : block.text}`
}

function build(state: EditorState, follow: (t: string, side?: boolean, anchor?: string) => void): DecorationSet {
  const doc = state.doc
  const focused = state.field(focusField)
  const sel = state.selection.ranges
  const text = doc.toString()
  const out: Range<Decoration>[] = []
  /** The cursor or selection touches [from, to]. */
  // During a search, the match being visited counts as "the cursor is here", so text that is normally
  // hidden (inside a link pill, a formula, a link's address) is shown with the match highlighted.
  const searching = state.field(isearchState, false) ?? null
  const visiting = searching ? searching.matches[searching.current] : undefined
  const found = (from: number, to: number) => !!searching && searching.matches.some((m) => m.from < to && m.to > from)
  const touches = (from: number, to: number) => (focused && sel.some((r) => r.from <= to && r.to >= from)) || (!!visiting && visiting.from <= to && visiting.to >= from)
  /** The cursor or selection is on one of the lines spanned by [from, to]. */
  const onLines = (from: number, to: number) => touches(doc.lineAt(from).from, doc.lineAt(to).to)

  // Parsed now only up to a little past the cursor (what is on screen); CodeMirror parses the rest in the
  // background and the field is built again as it does. Waiting for all of a long note slowed opening it. When the
  // cursor jumps past what is parsed so far (to the end of a long note just opened), the parse there gets the time
  // it needs, so the lines on screen are not shown unformatted for a moment.
  const upto = Math.min(doc.length, Math.max(...sel.map((r) => r.head)) + 20_000)
  const behind = syntaxTree(state).length < Math.max(...sel.map((r) => r.head))
  const tree = ensureSyntaxTree(state, upto, behind ? 300 : 40) ?? syntaxTree(state)
  const now = today()

  // Ranges whose inner syntax must be left alone: code, and things rendered as a single widget.
  const code: [number, number][] = []
  tree.iterate({
    enter(node) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode' || node.name === 'HTMLBlock' || node.name === 'CommentBlock' || node.name === 'Comment') {
        code.push([node.from, node.to])
        return false
      }
    },
  })
  const inside = (list: [number, number][], from: number, to: number) => list.some(([a, b]) => from >= a && to <= b)
  const overlaps = (list: [number, number][], from: number, to: number) => list.some(([a, b]) => from < b && to > a)
  const atoms: [number, number][] = []

  // Display math: $$ ... $$
  for (const m of text.matchAll(/\$\$([\s\S]+?)\$\$/g)) {
    const from = m.index!
    const to = from + m[0].length
    if (overlaps(code, from, to) || !m[1].trim()) continue
    atoms.push([from, to])
    const first = doc.lineAt(from)
    const last = doc.lineAt(to)
    const wholeLines = first.from === from && last.to === to
    if (first.number !== last.number && !wholeLines) continue
    if (onLines(from, to)) continue
    out.push(Decoration.replace({ widget: new MathWidget(m[1].trim(), true, wholeLines), block: wholeLines }).range(from, to))
  }
  // Inline math: $ ... $
  for (const m of text.matchAll(/(?<![\\$\w])\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?![\d$])/g)) {
    const from = m.index!
    const to = from + m[0].length
    if (overlaps(code, from, to) || overlaps(atoms, from, to)) continue
    atoms.push([from, to])
    if (!touches(from, to)) out.push(Decoration.replace({ widget: new MathWidget(m[1], false, false) }).range(from, to))
  }
  // Wikilinks: [[Target|label]]
  const resolve = resolver(useStore.getState().notes)
  for (const m of text.matchAll(/\[\[([^\]\n|#]+)(#[^\]\n|]*)?(?:\|([^\]\n]+))?\]\]/g)) {
    const from = m.index!
    const to = from + m[0].length
    if (overlaps(code, from, to) || overlaps(atoms, from, to)) continue
    atoms.push([from, to])
    if (touches(from, to)) continue
    const target = m[1].trim()
    const anchor = (m[2] || '').slice(1)
    // A block link reads as the note's name and the start of the block (the id means nothing to a reader);
    // a heading link as "Note#Heading".
    const label = (m[3] || (anchor.startsWith('^') ? blockLabel(target, anchor.slice(1)) : target + (m[2] || ''))).trim()
    out.push(Decoration.replace({ widget: new WikiWidget(target, label, !!resolve(target), follow, found(from, to), anchor) }).range(from, to))
  }
  // Footnotes: "[^label]" in the text shows as a small raised number (its order, as when reading), with the
  // footnote's text on hover; a click goes to the footnote. "[^label]: …" lines are drawn as footnotes.
  const DEF = /^\[\^([^\]\s]+)\]:\s?/
  const defs = new Map<string, { line: number; text: string }>()
  for (let n = 1; n <= doc.lines; n++) {
    const m = DEF.exec(doc.line(n).text)
    if (m && !overlaps(code, doc.line(n).from, doc.line(n).from)) defs.set(m[1], { line: n, text: doc.line(n).text.slice(m[0].length).trim() })
  }
  const numbers = new Map<string, number>()
  for (const m of text.matchAll(/\[\^([^\]\s]+)\](?!:)/g)) {
    const from = m.index!
    const to = from + m[0].length
    if (overlaps(code, from, to) || overlaps(atoms, from, to)) continue
    if (!numbers.has(m[1])) numbers.set(m[1], numbers.size + 1)
    atoms.push([from, to])
    if (touches(from, to)) continue
    const def = defs.get(m[1])
    out.push(Decoration.replace({ widget: new FootnoteRefWidget(String(numbers.get(m[1])), def?.text ?? 'No footnote written for this yet', def ? doc.line(def.line).from : -1) }).range(from, to))
  }
  for (const [label, def] of defs) {
    const line = doc.line(def.line)
    out.push(Decoration.line({ class: 'cm-footnote-def' }).range(line.from))
    const m = DEF.exec(line.text)!
    if (!touches(line.from, line.to)) out.push(Decoration.replace({ widget: new FootnoteLabelWidget(String(numbers.get(label) ?? label)) }).range(line.from, line.from + m[0].length))
  }

  // Block ids (" ^abc123" at the end of a line): hidden unless the cursor is on the line, then shown faintly.
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n)
    const m = BLOCK_ID.exec(line.text)
    if (!m) continue
    const from = line.from + m.index
    if (overlaps(code, from, line.to)) continue
    if (touches(line.from, line.to)) out.push(Decoration.mark({ class: 'cm-block-id' }).range(from, line.to))
    else out.push(hide.range(from, line.to))
  }

  // Company short links (go/name, b/123): clickable as they stand, the text is left alone.
  if (shortLinks.on) {
    for (const m of text.matchAll(shortLinkPattern())) {
      const from = m.index!
      const to = from + m[0].length
      if (overlaps(code, from, to) || overlaps(atoms, from, to)) continue
      // Not inside something that is already a link or an address.
      let taken = false
      for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(from, 1); n; n = n.parent) if (/^(Link|Image|URL|Autolink)$/.test(n.name)) taken = true
      if (taken) continue
      const href = shortLinkHref(m[0])
      out.push(Decoration.mark({ class: 'cm-link-text cm-shortlink', attributes: { 'data-href': href, title: `Open ${href}` } }).range(from, to))
    }
  }

  /** Hide a syntax mark together with the single space that follows it. */
  const hideMark = (from: number, to: number) => {
    const end = text[to] === ' ' ? to + 1 : to
    out.push(hide.range(from, end))
  }

  tree.iterate({
    enter(node) {
      const { name, from, to } = node
      if (inside(atoms, from, to)) return false

      if (name === 'FencedCode') {
        const first = doc.lineAt(from)
        const last = doc.lineAt(to)
        const active = onLines(from, to)
        // A ```tasks block is a live list of tasks until the cursor goes onto it. Unclosed, it stays text.
        const info = node.node.getChild('CodeInfo')
        if (info && text.slice(info.from, info.to).trim().toLowerCase() === 'tasks' && !active && last.number > first.number && /^\s*(```|~~~)\s*$/.test(last.text)) {
          const query = doc.sliceString(doc.line(first.number + 1).from, last.from).replace(/\n$/, '')
          out.push(Decoration.replace({ widget: new TaskBlockWidget(query), block: true }).range(first.from, last.to))
          return false
        }
        for (let n = first.number; n <= last.number; n++) {
          const line = doc.line(n)
          const fence = (n === first.number || n === last.number) && /^\s*(```|~~~)/.test(line.text)
          out.push(Decoration.line({ class: `cm-code-line${n === first.number ? ' cm-code-first' : ''}${n === last.number ? ' cm-code-last' : ''}${fence ? ' cm-code-fence' : ''}` }).range(line.from))
          if (fence && !active && line.length) out.push(hide.range(line.from, line.to))
        }
        return false
      }
      if (name === 'InlineCode') {
        out.push(Decoration.mark({ class: 'cm-inline-code' }).range(from, to))
        if (!onLines(from, to)) {
          const open = node.node.firstChild
          const close = node.node.lastChild
          if (open && close && open.name === 'CodeMark' && close.name === 'CodeMark' && open.to <= close.from) {
            out.push(hide.range(open.from, open.to), hide.range(close.from, close.to))
          }
        }
        return false
      }
      if (name === 'Table') {
        const source = text.slice(from, to)
        const model = parseTable(source)
        const raw = state.field(rawTable)
        const editingSource = !!raw && raw.from <= to && raw.to >= from
        if (model && !editingSource) {
          out.push(Decoration.replace({ widget: new TableWidget(source, model), block: true }).range(doc.lineAt(from).from, doc.lineAt(to).to))
        } else {
          for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) out.push(Decoration.line({ class: 'cm-table-source' }).range(doc.line(n).from))
          if (editingSource) out.push(Decoration.widget({ widget: new TableDoneWidget(), side: 1 }).range(doc.lineAt(from).to))
        }
        return false
      }
      if (name === 'Image') {
        if (!onLines(from, to)) {
          const m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)$/.exec(text.slice(from, to))
          if (m) out.push(Decoration.replace({ widget: new ImageWidget(m[2], m[1]) }).range(from, to))
        }
        return false
      }
      if (name === 'HorizontalRule') {
        if (!onLines(from, to)) out.push(Decoration.replace({ widget: new RuleWidget() }).range(from, to))
        return false
      }
      if (/^ATXHeading[1-6]$/.test(name)) {
        out.push(Decoration.line({ class: `cm-heading cm-heading-${name.slice(-1)}` }).range(doc.lineAt(from).from))
        return
      }
      if (name === 'Blockquote') {
        const first = doc.lineAt(from)
        const last = doc.lineAt(to).number
        const head = CALLOUT_LINE.exec(first.text)
        if (!head) {
          for (let n = first.number; n <= last; n++) out.push(Decoration.line({ class: 'cm-quote-line' }).range(doc.line(n).from))
          return
        }
        // A callout: "> [!type] Title". The whole quote is a coloured box; the first line is its title.
        const c = callout(head[1], head[2])
        for (let n = first.number; n <= last; n++) {
          const cls = `cm-quote-line cm-callout cm-callout-${c.color}${n === first.number ? ' cm-callout-head' : ''}${n === last ? ' cm-callout-last' : ''}`
          out.push(Decoration.line({ class: cls }).range(doc.line(n).from))
        }
        if (!touches(first.from, first.to)) {
          const at = first.text.indexOf('[!')
          const marker = /^\[![A-Za-z-]+\][+-]?\s*/.exec(first.text.slice(at))![0]
          // The [!type] marker is hidden; with no title of its own, the type's name stands in.
          out.push(Decoration.replace({ widget: head[2].trim() ? undefined : new CalloutTitleWidget(c.title) }).range(first.from + at, first.from + at + marker.length))
        }
        return
      }
      if (name === 'HeaderMark' || name === 'QuoteMark') {
        if (!onLines(from, to)) {
          hideMark(from, to)
          // The heading's level as faint # marks in the margin; only the Bear style shows them (styles.css).
          if (name === 'HeaderMark' && from === doc.lineAt(from).from) out.push(Decoration.widget({ widget: new HashWidget(to - from), side: -1 }).range(from))
        }
        return
      }
      if (name === 'EmphasisMark' || name === 'StrikethroughMark' || name === 'HighlightMark') {
        if (!onLines(from, to)) out.push(hide.range(from, to))
        return
      }
      if (name === 'ListMark') {
        // Nested items are indented by a fixed width per level (set in Settings), whatever spaces the file uses.
        const lineStart = doc.lineAt(from).from
        // Only whitespace before the marker: an ordinary list line (not one inside a quote).
        const plainStart = !/\S/.test(text.slice(lineStart, from))
        let depth = 0
        if (from > lineStart && plainStart) {
          depth = -1
          for (let n = node.node.parent; n; n = n.parent) if (n.name === 'BulletList' || n.name === 'OrderedList') depth++
          depth = Math.max(0, depth)
          if (depth > 0) out.push(Decoration.mark({ class: 'cm-list-indent', attributes: { style: `width: calc(${depth} * var(--list-indent))` } }).range(lineStart, from))
        }
        const task = /^ \[[ xX-]\] /.exec(text.slice(to, to + 5))
        const ordered = node.node.parent?.parent?.name === 'OrderedList'
        const spaced = text[to] === ' '
        // When a long item wraps, its later lines start under its text, not under the marker.
        // `marker` is the width of the marker with its space; each kind below is drawn at exactly that width.
        const hang = (marker: string) => {
          if (!plainStart) return
          const width = `calc(${depth} * var(--list-indent) + ${marker})`
          // The guide lines for nested items are drawn on the whole line, so they continue down the wrapped rows.
          const guides = depth > 0 ? `; background-size: calc(${depth} * var(--list-indent)) 100%` : ''
          out.push(Decoration.line({ class: depth > 0 ? 'cm-hang cm-hang-nested' : 'cm-hang', attributes: { style: `padding-left: ${width}; text-indent: calc(-1 * (${depth} * var(--list-indent) + ${marker}))${guides}` } }).range(lineStart))
        }
        if (task) {
          // Priority and dates written on the task: shown as small labels, red once the day has passed.
          const line = doc.lineAt(from)
          const open = text[to + 2] === ' '
          for (const m of line.text.matchAll(TASK_TOKENS)) {
            const a = line.from + m.index!
            const b = a + m[0].length
            if (a < to + 4 || overlaps(code, a, b) || overlaps(atoms, a, b)) continue
            // Only a missed deadline is late; a planned day that has passed just means the task is in Today.
            const cls = m[1] ? `cm-task-pri cm-task-pri-${4 - Number(m[1])}`
              : m[4] ? 'cm-task-date cm-task-someday'
              : m[5] ? 'cm-task-date cm-task-done-on'
              : m[3] ? `cm-task-date cm-task-due${open && m[3] < now ? ' late' : open && m[3] === now ? ' now' : ''}`
              : m[6] ? 'cm-task-date cm-task-repeat'
              : m[7] ? 'cm-task-date cm-task-remind'
              : `cm-task-date${open && m[2] <= now ? ' now' : ''}`
            const title = m[1] ? ['', 'High', 'Medium', 'Low'][Number(m[1])] + ' priority' : m[4] ? 'Someday: kept out of Today, Upcoming and Anytime' : m[5] ? (m[0].startsWith('@cancelled') ? 'Cancelled on this day' : 'Done on this day') : m[3] ? 'Due date' : m[6] ? `Repeats: ${m[6]}. Ticking it adds the next one.` : m[7] ? 'Reminder: a notification at this time while Margin is open' : 'Planned for this day'
            // Dates become pills while the cursor is elsewhere; on the line they are the text, to edit.
            const kind = m[2] ? 'planned' : m[3] ? 'due' : m[4] ? 'someday' : m[5] ? (m[0].startsWith('@cancelled') ? 'cancelled' : 'done') : ''
            if (kind && !onLines(a, b) && (kind !== 'done' && kind !== 'cancelled' ? true : !open)) {
              const label = kind === 'planned' ? shortDate(m[2], now) : kind === 'due' ? `Due ${shortDate(m[3], now)}` : kind === 'someday' ? 'Someday' : `${kind === 'done' ? 'Done' : 'Cancelled'} ${shortDate(m[5], now)}`
              out.push(Decoration.replace({ widget: new TaskDateWidget(kind, label, cls, `${title}. Put the cursor on the line to edit it.`) }).range(a, b))
            } else out.push(Decoration.mark({ class: cls, attributes: { title } }).range(a, b))
          }
          if (!onLines(from, to)) {
            out.push(hide.range(from, to + 1))
            // The box takes the place of "[ ]" and the space after it, at a fixed width.
            out.push(Decoration.replace({ widget: new CheckboxWidget(text[to + 2] !== ' ', text[to + 2] === '-') }).range(to + 1, to + 5))
            if (text[to + 2] !== ' ') out.push(Decoration.line({ class: text[to + 2] === '-' ? 'cm-task-done cm-task-cancelled' : 'cm-task-done' }).range(doc.lineAt(from).from))
            hang('var(--task-marker)')
          } else hang('1.85em')
        } else if (ordered) {
          // Wide enough for the digits, the dot and the space, so every number in a list lines up.
          const width = `${((to - from - 1) * 0.62 + 0.8).toFixed(2)}em`
          out.push(Decoration.mark({ class: 'cm-list-number', attributes: { style: `width: ${width}` } }).range(from, spaced ? to + 1 : to))
          hang(width)
        } else if (!touches(from, to)) {
          out.push(Decoration.replace({ widget: new BulletWidget() }).range(from, spaced ? to + 1 : to))
          hang('var(--bullet-marker)')
        } else hang('var(--bullet-marker)')
        return
      }
      // A bare web address typed into the text: show and treat it as a link.
      if (name === 'URL') {
        const parent = node.node.parent?.name
        if (parent !== 'Link' && parent !== 'Image' && /^(https?:\/\/|www\.|mailto:)/i.test(text.slice(from, to))) {
          out.push(Decoration.mark({ class: 'cm-link-text', attributes: { 'data-href': text.slice(from, to) } }).range(from, to))
        }
        return
      }
      if (name === 'Link') {
        const marks = node.node.getChildren('LinkMark')
        const url = node.node.getChild('URL')
        // Only inline links: [text](url)
        if (marks.length >= 4 && url && text[marks[1].to] === '(') {
          const href = text.slice(url.from, url.to)
          const shown = !onLines(from, to)
          // On a task's own line a link (where it came from: [Chat](…), [Email](…)) shows as a small pill, as in
          // the Triage view; elsewhere it is a link in the sentence. On the cursor's line it is shown as typed.
          const pill = shown && TASK_LINE.test(doc.lineAt(from).text)
          out.push(Decoration.mark({ class: pill ? 'cm-link-text cm-task-link' : 'cm-link-text', attributes: { title: href, 'data-href': href } }).range(marks[0].to, marks[1].from))
          if (shown) out.push(hide.range(marks[0].from, marks[0].to), hide.range(marks[1].from, to))
        }
        return
      }
    },
  })

  // The other lines of a list item (an image pasted under it, notes under a task, a wrapped paragraph) line up
  // with the item's text, as its own wrapped rows do, whatever spaces the file uses: the leading spaces take no
  // room and the line is padded to the item's text instead.
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n)
    const lead = /^\s*/.exec(line.text)![0].length
    if (lead === line.length) continue
    const start = line.from + lead
    if (inside(code, start, start)) continue
    let item: ReturnType<typeof tree.resolveInner> | null = null
    let lists = 0
    let skip = false
    for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(start, 1); node; node = node.parent) {
      if (node.name === 'ListItem' && !item) item = node
      if (node.name === 'BulletList' || node.name === 'OrderedList') lists++
      if (node.name === 'Blockquote' || node.name === 'Table') skip = true
    }
    if (!item || skip || doc.lineAt(item.from).number === n) continue
    const mark = item.getChild('ListMark')
    const markLine = mark && doc.lineAt(mark.from)
    // Only items that are lined up themselves: their marker has nothing but spaces before it.
    if (!mark || !markLine || /\S/.test(text.slice(markLine.from, mark.from))) continue
    const depth = Math.max(0, lists - 1)
    const marker = /^ \[[ xX-]\] /.test(text.slice(mark.to, mark.to + 5))
      ? 'var(--task-marker)'
      : item.parent?.name === 'OrderedList'
        ? `${((mark.to - mark.from - 1) * 0.62 + 0.8).toFixed(2)}em`
        : 'var(--bullet-marker)'
    const guides = depth > 0 ? `; background-size: calc(${depth} * var(--list-indent)) 100%` : ''
    out.push(Decoration.line({ class: depth > 0 ? 'cm-list-cont cm-hang-nested' : 'cm-list-cont', attributes: { style: `padding-left: calc(${depth} * var(--list-indent) + ${marker})${guides}` } }).range(line.from))
    if (lead) out.push(Decoration.mark({ class: 'cm-list-cont-lead' }).range(line.from, start))
  }

  try {
    return Decoration.set(out, true)
  } catch {
    return Decoration.none
  }
}

export function livePreview(follow: (target: string, side?: boolean, anchor?: string) => void): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, follow),
    update(deco, tr) {
      const changed =
        tr.docChanged || tr.selection !== undefined || tr.effects.some((e) => e.is(setFocus) || e.is(setRawTable) || e.is(setMatches)) || tr.startState.field(rawTable) !== tr.state.field(rawTable) || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      return changed ? build(tr.state, follow) : deco
    },
    provide: (f) => EditorView.decorations.from(f),
  })
  return [focusField, rawTable, field, EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing))]
}
