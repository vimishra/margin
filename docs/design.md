# Margin design and development flow

This document explains how Margin is built, why it is built that way, and the recommended way to change it. Read it before making a non-trivial change. For how to use the app, see the [user guide](user-guide.md); for the day-to-day routine it is built around, see the [theory of operations](operations.md); for the Triage view and the note it reads, the [triage guide](triage.md). A full, implementation-neutral description of what the app must do is in the [product specification](specification.md).

## Contents

- [Principles](#principles)
- [The pieces](#the-pieces)
- [How data flows](#how-data-flows)
- [The file format](#the-file-format)
- [Key decisions](#key-decisions)
- [Where to change what](#where-to-change-what)
- [Recommended development flow](#recommended-development-flow)
- [Known limits](#known-limits)

## Principles

These settle most design questions. When two of them pull apart, the earlier one wins.

1. **The notes are plain files.** A note is a markdown file a person can read and edit without Margin. Nothing essential lives only in the app.
2. **Nothing is lost quietly.** Deleting moves to a trash folder. Edits are snapshotted. An import copies and never changes its source.
3. **Fast with hundreds of notes.** Everything is loaded into memory once; search, backlinks and lists work from there.
4. **Keyboard and mouse are both first-class.** Every action has a shortcut and a visible control.
5. **One codebase.** The desktop app is the web app in a window, not a second implementation.

## The pieces

```
┌─────────────────────────── Desktop shell (src-tauri/) ───────────────────────────┐
│  window, menu bar, right-click menu, folder picker, print, global hotkey         │
│                                                                                  │
│  ┌────────────── Web app (src/) ──────────────┐      ┌─── Server (crates/) ────┐ │
│  │  React views                               │ HTTP │  Rust, on 127.0.0.1     │ │
│  │  store.ts: all notes in memory, autosave   │◄────►│  reads and writes files │ │
│  │  CodeMirror editor with live preview       │ JSON │  history, trash, import │ │
│  └────────────────────────────────────────────┘      └────────────┬────────────┘ │
└───────────────────────────────────────────────────────────────────┼──────────────┘
                                                                    ▼
                                                    vault/  (markdown files on disk)
```

**Server** (`crates/margin-server`, Rust: axum and tokio). Bound to `127.0.0.1`, it is the only thing that touches the notes folder. It scans the folder into memory (reading files in parallel), serves it as JSON, writes changes back, keeps version snapshots, moves deleted notes to the trash, stores attachments and runs the Obsidian import (`obsidian.rs`). The built page, the guides and Margin's example themes are compiled into it, so one file serves everything. Front matter is written exactly as the Node server of Margin 1.x wrote it (`yaml.rs`, a port of the parts of js-yaml 4 that front matter uses, checked against 3,400 recorded cases), so a note is never rewritten just because the program that saves it changed; `tests/server/parity.mjs` runs the same requests against both servers and compares the answers and the files. `crates/margin-web` runs it on its own for the browser; the desktop app runs it in-process.

**Web app** (`src/`). React and TypeScript, built with Vite.

- `store.ts` holds every note in memory (Zustand) along with settings, tabs and panes. It owns autosave and routing.
- `components/` are the views: the note editor, canvas, calendar, lists, the ⌘K palette, settings.
- `lib/` is logic with no interface: markdown rendering, the canvas format, links and backlinks, search, dates, export, and the text side of reorganising (`lib/refactor.ts`: sections, splitting at headings, shifting heading levels, relinking) and archiving (`lib/archive.ts`: sinking a ticked task to the end of its list, moving ticked tasks into an Archive section).
- `refactor.ts` and `archive.ts` are the actions built on those: extract, move a section, turn into a notebook, merge; archive a section, a note or every note, and move a project to the Archive notebook. They change notes only through `createNote` and `updateNote`, like any edit, and each offers one Undo that restores every note it touched if none has been edited since.

**Editor** (`components/Editor.tsx` and its helpers). CodeMirror 6 with extensions written for Margin:

| File | Does |
| --- | --- |
| `livePreview.ts` | Renders markdown in place: hides syntax off the cursor line, draws math, images, link pills, checkboxes, callouts and footnote numbers |
| `tableWidget.ts` | The in-place table editor |
| `lists.ts` | Nesting, renumbering and moving list items |
| `isearch.ts` | Incremental search and smart line-start |
| `folding.ts` | Folding sections and list items: what folds, the arrows, the fold commands, org-mode cycling on headings (`cycleSection` for Tab, `cycleNote` for ⇧Tab, `foldToLevel`), and remembering folds per note in local storage (line, text, and how far a partial fold reaches) |

**Installing on another Mac** (`scripts/install-latest.sh`, installed as `~/.local/bin/margin-update`). Downloads the Apple-silicon `.dmg` of the newest (or a named) release with `gh`, or with `curl` and a read-only token in `~/.config/margin/github-token`; neither sets the quarantine attribute a browser adds, so Gatekeeper does not block the ad hoc signed app. It quits Margin, copies `Margin.app` out of the mounted image with `ditto`, and reads the release JSON with `plutil`, so it needs nothing beyond macOS. `MARGIN_APPS` and `MARGIN_SELF_COPY` point it at scratch folders for testing.

**Printable guides.** `npm run docs:pdf` (`scripts/docs-pdf.mjs`) prints each `docs/*.html` page to a PDF with headless Chrome, driven over the DevTools protocol with Node's own WebSocket, and puts an HTML and a PDF copy of every guide in `build/Documentation/`, which is generated and not checked in. The installer carries that folder beside the app (`scripts/make-dmg.sh`) and the app carries it in `Resources/Documentation`, which Help → Printable Guides… opens. It must be run before `tauri build`, which stops if the folder is missing.

**Note checker** (`tools/check_note.py`). A read-only Python script for a note that will not open: it reports encoding problems, odd characters, long lines, unclosed code blocks and comments, deep nesting, wide tables, and other notes with the same id, as counts and line numbers only, never the text, so its output can be shared. Shipped in `Resources/tools` beside `margin-tasks`.

**Command-line tool** (`tools/margin_tasks.py`). A single Python file, standard library only, that lists tasks by reading the notes folder directly. It never writes. It re-implements the task rules of `lib/tasks.ts`, and `tests/task-cases.json` holds cases that both must satisfy (`npm run test:tasks`). It is packaged into the app's `Resources/tools`, and Help → Command-Line Tool… links it into `~/.local/bin` as `margin-tasks`: a folder the user owns, so the app never needs administrator rights.

**Desktop shell** (`src-tauri/`, Tauri 2). Starts the server inside the app, opens a window on it in the system's own web view (WKWebView with Core Text on a Mac, WebKitGTK on Linux), and adds what a browser cannot: a menu bar, a native right-click menu (built from what the page says is under the pointer), a folder picker, printing and the keys that work from any app (Quick task and Quick capture: `global_defaults` in `main.rs`, overridden by `globalKeys` in the app's own `config.json`, set in Settings → Shortcuts). It uses the same app folder as the Electron app did (`~/Library/Application Support/Margin`), so the notes folder, history and trash carry over, and on first start it reads the Electron app's local storage (`legacy.rs`) so the page's settings come across. `src/desktop.ts` is the bridge the page uses to reach those; every command it may call is declared in `build.rs` and allowed in `capabilities/default.json`. On a Chromebook it asks GTK for X11 and turns off GPU buffers, which Crostini lacks. On Linux the title bar and menu bar are GTK's, and the menu bar shows the window's background through it: `reportWindowTheme` in `store.ts` (called by `applyAppearance`) sends the page's theme setting and background colour to the `set_window_theme` command, which sets the window's background and GTK's light or dark preference ("system" hands the choice back, since the web view reads its `prefers-color-scheme` from that same preference). `enableGTKAppId` in `tauri.conf.json` gives the GTK application the identifier `org.vikasmishra.margin`: under Wayland on ChromeOS, sommelier takes the id it passes to the shelf from GTK's application id (an anonymous application arrives as `wayland.(null)` and gets the generic icon), so a launcher entry must be named `org.vikasmishra.margin.desktop` to be matched there; under X11 the window class `margin` is matched as before. `scripts/install-launcher.sh` writes such an entry, and the icons, for a copy built from the source.

## How data flows

### Starting up

1. The server scans the notes folder and parses every `.md` file.
2. The page asks for `/api/state` and gets all notes, the folder list and the vault's config.
3. `store.ts` keeps them in memory. From here, reading is instant: no view asks the server for a note.

When the window regains focus the page asks again, so edits made in another program appear.

### Typing in a note

```
keystroke → CodeMirror → onChange → store.updateNote()
                                      ├─ updates the note in memory at once (the UI follows)
                                      └─ schedules a save 450 ms later
save → PUT /api/notes/:id → server writes the file, snapshots a version
     → response merged back, keeping anything typed meanwhile
```

Saves for one note never overlap: a second save waits for the first. On closing the window, pending saves are sent immediately.

### Renaming or moving a note

The title is the file name, so a rename is a file rename. The server also rewrites `[[Old title]]` in every other note and returns the notes it touched. A note's `id` (in its frontmatter) never changes, which is what tabs, history and the address bar refer to.

### Search, links and tags

All derived in the browser from the notes in memory:

- **Search** (`lib/search.ts`) keeps a MiniSearch index and re-indexes only notes that changed.
- **Backlinks and tags** (`lib/links.ts`) parse each note once and cache the result until its text changes.
- **Tasks** (`lib/tasks.ts`) are the checkbox lines of every note, parsed the same way. Priority and dates are plain text on the line (`P2`, `>2026-10-08` or `>someday`, `@due(2026-10-10)`, `@done(2026-10-07)`), so the Tasks view and the panel under a daily note are views over the files, never a second copy. Changing a task rewrites its one line in its note. The lists follow Things 3: a planned day is a start date (the task is in Today from then until ticked), only a missed `@due` is overdue, and `>someday` keeps a task out of Today, Upcoming and Anytime. `allTasks` marks the tasks of the Inbox note (`isInboxNote`: the note called Inbox in the Inbox notebook) as `inInbox`; `inInbox(t)` is the Inbox list, open ones with no planned day and not Someday, and Anytime and No date leave them out. `moveTasksToNote` in `store.ts` moves task lines, with the lines under them, into another note, under a heading when given (M uses `OPEN_THREADS`, made by `appendToNote` when missing); `moveTaskToNewNote` makes the note first. `projectsOf` decides which project groups a task is listed under (its own project note, projects linked on its line, or the projects its meeting note links); `projectGroups` in `TasksView.tsx` draws them. Every way of ticking (the Tasks view, the editor's checkbox and ⌘↵, read mode) goes through `setLineDone`, which adds or removes `@done(date)` when `settings.logCompletion` is on.

### Live preview

`livePreview.ts` builds a set of decorations from CodeMirror's syntax tree on every change or cursor move:

- syntax marks on lines without the cursor are hidden
- math, images, note links, checkboxes and tables are replaced by widgets
- whatever the cursor (or the current search match) touches is left as raw text

The document itself is always plain markdown. Preview is only decoration, so what is saved is exactly what was typed.

### Shortcuts

`shortcuts.ts` defines each action with a default key combination per platform. One handler in `App.tsx` turns a key press into a combination, looks up the action and runs it. Overrides are stored in settings. In the desktop app the page sends the current keys to the shell so the menu bar shows them.

### Two panes

The main pane follows the address bar (`#/note/<id>`). The side pane is separate state in the store (`side`, `sideTabs`). `activePane` records which one was last clicked; commands that act on "the current note" read it. `switchPane()` in `store.ts` (the `otherPane` action) flips it from the keyboard, focuses the other pane's editor or view, and adds the `pane-flash` class for the fading frame.

## The file format

```markdown
---
id: 3f9a1c20be
tags: [atlas, plan]
pinned: true
created: '2026-10-01T09:12:00.000Z'
updated: '2026-10-06T08:30:00.000Z'
---
The page, in ordinary markdown.

<!-- canvas -->
<!-- card id=c1 x=0 y=0 w=280 h=170 color=amber -->
Each canvas card is markdown too.
<!-- /card -->
<!-- edge from=c1 to=c2 -->
```

- The **file name** is the title. Folders are notebooks.
- **Frontmatter** holds `id`, `type` (`daily`, `article`, `scratch`), `tags`, `pinned`, dates, and for some types `expires`, `source`, `status`, `view`. Keys Margin does not know are kept as they are.
- The **canvas** is appended after a marker, as cards in HTML comments. Other markdown tools show the page and ignore the canvas.
- **Images** are ordinary markdown images; a width is written as `![name|400](path)`.

Beside the notes: `attachments/` (or the name chosen in settings) and `.margin/config.json` for settings that belong to the folder: the attachments folder name and the tags each notebook gives its notes.

Not in the notes folder: version history and deleted notes. A synced notes folder would otherwise carry a copy of every note many times over, and Google Docs lists anything that reads as Markdown. They are kept per computer in the app's data folder (`MARGIN_DATA_DIR`, which `electron/main.mjs` sets to its `userData` profile; the server falls back to `~/Library/Application Support/Margin`): `Notes folders/<folder name> <8 hex of its path's sha1>/history/<id>/<time>.snapshot` and `…/trash/<time>-<name>.md.deleted`. At start-up `moveOldFolders()` copies any `.history/` and `.trash/` left in the notes folder by versions before 1.26 into it, file by file (the notes folder can be on another disk), and removes them; `renameOldCopies()` then renames leftover `.md` copies. `/api/state` returns the folder as `local`, shown in Settings.

## Key decisions

| Decision | Why | Cost |
| --- | --- | --- |
| A local server, not direct file access from the page | Works the same in a browser and in the desktop app; one place enforces the file rules | A process has to be running |
| All notes in memory | Search, backlinks and switching are instant | Start-up reads every file; fine for thousands, not for hundreds of thousands |
| Live preview over a rich-text editor | The file is exactly what was typed, so math and tables round-trip | Preview is rebuilt on each change; some things (tables in tables, nested embeds) are not rendered |
| Canvas stored inside the note | One file per note, readable anywhere | Large canvases make long files |
| Title as file name, links by title | Files make sense in Finder and in other tools | Two notes with one title are ambiguous to a link; a rename rewrites links |
| Tauri over Electron | A 23 MB installer instead of 250 MB, start-up in about half a second, text drawn by the system's own engine | The page runs in WebKit, not Chromium, so it is tested in both; no spelling suggestions in the right-click menu; PDF export goes through the print dialog |
| Settings in the browser's storage | Simple, immediate | Not shared between the desktop app and a browser; the attachments folder is the exception and lives in the vault |
| Shortcuts handled in the page | They can be customised in one place | The desktop menu has to be told what to display |

## Where to change what

| To change | Look in |
| --- | --- |
| How a note is read, written or renamed | `crates/margin-server/src/core.rs` (`to_record`, `serialize`, `update_note`); front matter in `yaml.rs` |
| What a new setting does | `Settings` and `DEFAULT_SETTINGS` in `src/store.ts`, then `components/SettingsModal.tsx` |
| A shortcut or its default | `src/shortcuts.ts`; the action itself in `src/commands.tsx` |
| How markdown looks while editing | `components/livePreview.ts` and the "live preview" part of `src/styles.css` |
| How markdown looks when reading or exported | `lib/markdown.ts`, `lib/export.ts` |
| What counts as a task, its details, the lists in the Tasks view | `lib/tasks.ts`; the view itself in `components/TasksView.tsx`. Make the same change in `tools/margin_tasks.py`, re-record the cases with `node scripts/task-fixtures.mjs --write`, and run `npm run test:tasks`. |
| The guides' HTML pages, their find bar (⌘F) | `scripts/build-docs.mjs` (`npm run docs`): the page template, its styles and the find script; Edit → Find… in `src-tauri/src/menu.rs` calls `window.marginFind` when a guide window is in front, and otherwise sends `find` to the main window (`findHere` in `App.tsx`) |
| Quick capture and Quick task | `QuickCapture` in `components/Overlays.tsx`; the one-line task editor in `components/TaskCapture.tsx`, its suggestions in `captureCompletions` (`Editor.tsx`), dates in words in `resolveTaskWords` (`lib/tasks.ts`), saving in `captureTask` (`store.ts`) |
| Folding | `components/folding.ts`; the commands go through `applyFormat` in `NoteView.tsx` to `EditorHandle.fold`; Tab and ⇧Tab on headings are bound in `Editor.tsx`'s keymap, before the list keys |
| Extract, move a section, turn into a notebook, merge | `src/refactor.ts`, with the text rules in `lib/refactor.ts`; the note pickers are the `moveSection` and `merge` modes in `components/Palette.tsx` |
| Ticked tasks sinking, archiving | `lib/archive.ts` (rules: `sinkTask`) and `src/archive.ts` (commands); every tick path sinks through `afterTick` in `lib/repeat.ts` |
| The keys that work from any app | `global_defaults` and `register_global_keys` in `src-tauri/src/main.rs`; the settings rows are `GlobalKeyEditor` in `components/SettingsModal.tsx` |
| Tag suggestions under a title | `Tags` in `components/NoteView.tsx` |
| Recently deleted (the trash) | `list_trash`, `restore_trash`, `remove_trash`, `trash_file` and `move_file` in `crates/margin-server/src/core.rs` (`/api/trash…`); the page in `components/TrashView.tsx`; `restoreFromTrash` and `refreshTrash` in `store.ts` |
| Saving safely: versions, refused saves, atomic writes, outside changes | Server: `syncFromDisk`, `writeRecord` (temp file and rename) and the version check in `PUT /api/notes/:id`, `POST /api/versions`. Page: `flush` sends `base`, `conflict` shows the newer version with Use mine (a sticky `toast`), `watchNotes` checks notes on screen every 10 s (`store.ts`) |
| The triage note | The setting `triage.note` in `.margin/config.json` (`clean_note_path`, `reload_config` in `crates/margin-server/src/core.rs`; `triage` in the store, `setTriageNote`, `triageNote`, `hiddenTaskNotes`, `isProtectedNote`); its archive `triage.archive` (`triageArchiveNote`, `triagePaths` and `useHiddenTaskNotes` in `store.ts`, which every task list uses; `isProtectedNote` covers both, `isTriageNoteId` only the triage note; `TriageArchiveRow` in Settings; `read_notes` in `tools/margin_tasks.py`; a case in `tests/task-cases.json`); left out by `allTasks(…, hidden)` in `lib/tasks.ts` and `read_notes` in `tools/margin_tasks.py`; ticks there skip `afterTick` (`editorNote` facet in `lists.ts`, `Preview`'s `noteId`, `updateTask`); archiving skips it (`src/archive.ts`); the row `TriageNoteRow` in Settings → Triage |
| The Triage view | Reading the note in `lib/triage.ts` (`parseTriage`, `readTaskLine`, `triageId`; the line edits `changeTaskLine`, `applyTriageAction`, `locateTask`; moving `blockLines`, `hasOpenTaskLinking`, `insertUnderHeading`, `removeBlock`, `removeBlocks`; rules `resolveDestination`, `findNote`, `ruleMatches`, `prepareBlock`; tests in `scripts/triage-check.mjs` with `tests/triage/example.md`, `npm run test:triage`); the view in `components/TriageView.tsx`; acting (read fresh, change, save with base, retry, Undo) in `src/triage.ts` (`triageAct`, `triageMoveMany` (and `triageMove` for one) with `saveFresh` and `undoMove`, `moveByRules`, `moveCategory`, `moveToPicked`, `destinationOf`; settings `cleanTriage` in `server/index.mjs`, `setTriage` and `addTriageRule` in `store.ts`, `TriageMoveRows` in `SettingsModal.tsx`; the picker is the `triageMove` mode in `components/Palette.tsx`; with `saveNow` and `takeNote` in `store.ts` and `GET /api/notes/:id/fresh`); the route `#/tasks/triage` in `App.tsx`; the sidebar entry and count in `Sidebar.tsx`; the command `gotriage` |
| The triage note beside the view, and task keys in the note | `showInNote` in `TriageView.tsx` (N, the button, the menu, following ↑ ↓) uses `openSideAt(…, quiet)` and `openSide(id, activate)` in `store.ts`: the `jump` gets `quiet`, so `NoteView` calls the editor's `peek` (scroll and light up, no cursor, no focus) and does not autofocus a note opened that way; in read mode it finds the list item by `data-line` (set on headings and list items in `lib/markdown.ts`). The note's task keys go through `src/triageEditor.ts` (`triageKey` for tick, cancel and today, `triageTasksAt` for the date picker, `moveTaskFromEditor` for `taskMove`/`taskMoveTo`), called from the editor handle in `Editor.tsx`, the checkbox in `livePreview.ts` and `Preview.tsx`; any other note falls through to the usual edit. Outside changes reach an open editor as the smallest changes (`textChanges` in `lib/textDiff.ts`), annotated `externalChange` and never reported back through `onChange` |
| Colour themes (Bear's format) and paragraph spacing | Server: `crates/margin-server/src/themes.rs` (Bear's themes read from the Bear app, `MARGIN_BEAR_THEMES` for tests; `.margin/themes/*.theme` in the notes folder; a theme's `base theme` merged in on import). Reading and mapping: `src/lib/themes.ts` (`themeValue` follows `$` references, `themeVars` → CSS variables, `isDarkTheme`). Applying: `applyColorTheme` in `applyAppearance()` (`store.ts`; settings `themeLight`, `themeDark`, `paragraphSpacing`; state `colorThemes`, `loadThemes`). Rules under `:root[data-color-theme]` and the paragraph spacing at the end of `styles.css`. The gallery: `components/ThemeGallery.tsx` (`ThemeCard` draws a theme as a small page; opened by `ui({ themeGallery: 'light' | 'dark' })`, rendered beside `main` in `App.tsx`); Settings shows only the two choices (`ColorThemeRows` in `SettingsModal.tsx`); the command `colorTheme` |
| Who the server answers, and what the page may load | `may_ask` and `guard` in `crates/margin-server/src/lib.rs` (the Host, `Origin` and `Sec-Fetch-Site` checks, 403 otherwise; tested there); `content_policy` there, sent with index.html by `page`; the notes folder's `remoteContent` in `core.rs` (`put_config`, `remote_content`); `setRemoteContent` in `store.ts` and its row in `SettingsModal.tsx` (Files & data); the message when something is held back in `src/remoteContent.ts` (started in `App.tsx`) |
| Cancelled tasks (`[-]`) | `setLineCancelled` and `lineCancelChanges` in `lib/tasks.ts` (and `tools/margin_tasks.py`); `toggleCancel` in `lists.ts`; the box in `livePreview.ts` (`CheckboxWidget`), the `cancelled_tasks` rule in `lib/markdown.ts`, `TaskRow` in `TasksView.tsx`; styles `box-cancelled` and `cm-task-cancelled` |
| Repeating tasks | The rules and next dates in `lib/repeat.ts`; `afterTick` there is called by every tick path (`dispatchTick` in `lists.ts` for the editor's checkbox and shortcut, `Preview.tsx`, `updateTask` in `store.ts`); `@repeat` is read in `lib/tasks.ts` and `tools/margin_tasks.py` |
| Reminders | `src/reminders.ts` (checks every 20 s, started in `App.tsx`); the notification in `src-tauri/src/platform.rs` (the `notify` command); `@remind` is read in `lib/tasks.ts` (`parseRemind` for words) and `tools/margin_tasks.py` |
| Tasks blocks (```` ```tasks ````) | The filter and the choice of tasks in `lib/taskQuery.ts`; the panel in `components/TaskBlock.tsx` (also `mountTaskBlocks` for read mode and `taskBlockSnapshot` for exports); the editor widget `TaskBlockWidget` in `livePreview.ts`; read mode's mount point is the `fence` rule in `lib/markdown.ts` |
| Search in ⌘K: words, phrases, `in:`, `is:`, `-word` | `parseSearch`, `search` and `taskPasses` in `lib/search.ts`; the results and their group heading in `components/Palette.tsx` |
| Slash commands, link completion | `slashCommands` and `completions` in `components/Editor.tsx` |
| The Bear style | `look` in `Settings` (`store.ts`); `applyAppearance` sets `data-look`, the Bear font (`BEAR_FONT`) and list-marker colour; the colours are the `:root[data-look='bear']` block in `src/styles.css`; the heading `#` marks in the margin are `HashWidget` in `livePreview.ts` |
| Heading and block links (`[[Note#Heading]]`, `[[Note#^id]]`) | Ids and finding the line: `lib/blocks.ts` (`anchorLine`, `blocksOf`); completion `anchorCompletions` and `EditorHandle.blockLink` in `Editor.tsx`; pills `WikiWidget` and `blockLabel` in `livePreview.ts`; following `followLink` in `Preview.tsx`; read mode's `anchor` in the wikilink rule and the `block_ids` rule in `lib/markdown.ts`; task text drops the id in `parseTaskText` (`lib/tasks.ts` and `tools/margin_tasks.py`) |
| Callouts | Types, titles and colours in `lib/callouts.ts`; the editor's line classes and `CalloutTitleWidget` in `livePreview.ts`; read mode's `callouts` rule in `lib/markdown.ts`; styles in `src/styles.css` and `DOC_CSS` in `lib/export.ts` |
| Footnotes | Editor: `FootnoteRefWidget` and `FootnoteLabelWidget` in `livePreview.ts`, the slash command in `Editor.tsx`; read mode and exports: `markdown-it-footnote`, set up in `lib/markdown.ts`; in-page jumps in `Preview.tsx` |
| Properties under the title | `components/Properties.tsx`; on the server, `publicNote` (`properties`) and `clean_properties` in `update_note` in `crates/margin-server/src/core.rs` (stored as the record's `extra`) |
| The status bar | `StatusBar` in `components/NoteView.tsx`; the counting in `lib/stats.ts`; the setting `statusBar` |
| Focus tasks | The rules (`withTag`, `isFocus`, `focusTasks`, `projectList`, `taskKey`) in `lib/focus.ts`; F, the next-step prompt and first-seen days (`toggleFocus`, `watchFocus`, `addNextStep`, local storage `focusSeen`) in `src/focus.ts`, started in `App.tsx`; the box in `components/FocusStrip.tsx` (used by `TasksView` on Today and `TriageView`); the Focus group in `DayTasks` (`TasksView.tsx`); F in Triage is `moveByRules(task, tag)` in `src/triage.ts`, which passes the tag through `MovePlan.tag` (and the palette's `triageTag`) to `tagTaskLine`; the setting `focusTag` |
| The Weekly review | `components/ReviewView.tsx` (route `review` in `types.ts`, `parseHash` in `store.ts`, `App.tsx`; the sidebar entry under Tasks in `Sidebar.tsx`; the command `goreview`); projects from `projectList` in `lib/focus.ts`; Triage counts from `parseTriage`; Archive is `archiveProject(note)` in `src/archive.ts` |
| The menu bar or right-click menu | `src-tauri/src/menu.rs`; what the page reports under the pointer in `src/desktop.ts` |
| Colours, spacing, fonts | The tokens at the top of `src/styles.css` |
| The starter notes | `scripts/seed-notes.mjs`, then `npm run seed` writes `crates/margin-server/seed.json` |

Adding a setting takes four steps: add it to the `Settings` type, give it a default, use it where it matters, add a row in `SettingsModal.tsx`. The settings search picks the row up automatically.

## Recommended development flow

### Set up

```bash
npm install
npm run dev
```

`npm run dev` serves the app at http://localhost:4321 and reloads the page as files change. Vite passes `/api`, `/files` and `/docs` to the Rust server one port up (`scripts/dev.mjs`). Changes under `crates/` or `src-tauri/` need a restart.

Use a throwaway notes folder while developing, so tests never touch real notes:

```bash
VAULT_DIR=/tmp/margin-test npm run dev
```

### Make a change

1. **Decide where it belongs** using the table above. Keep file rules in the server, state in the store, and rendering in components.
2. **Change the smallest thing that works.** Match the surrounding code.
3. **Type-check:** `npm run typecheck`.
4. **Try it in the browser** with the throwaway folder. Check the thing you changed and the things next to it.
5. **Try it in the desktop app** (`npm run app`) if it touches shortcuts, menus, files or the window.

### Check before committing

- Does the note file still look right in a plain text editor?
- Does it survive a reload and a restart?
- Does it work in both light and dark themes?
- With two panes open, does it act on the active one?
- Is anything deleted that should have gone to the trash?

### Commit and publish

```bash
git add -A
git commit -m "Describe what changed and why"
git push
```

Work on a branch for anything larger than a small fix, and merge when it is tested.

### Build installers

```bash
npm run app:dist
```

This writes an installer for the current system to `release/`. Build on each system you want to ship for. Builds are unsigned; signing needs an Apple or Windows developer certificate.

### Rebuild the documentation

The HTML guides are generated from the markdown ones:

```bash
npm run docs
```

## Known limits

- **One window.** The desktop app has a single window with up to two panes.
- **No sync.** Put the notes folder in a synced location if you want it on several machines. Two machines editing the same note at once will conflict at the file level.
- **Titles must be unique to link reliably.** Links go by title.
- **Search inside tables and rendered math** counts matches but does not highlight them until opened.
- **Settings are per app,** except the attachments folder.
- **Few automated tests.** Only the task rules are covered, by `npm run test:tasks`, which checks the app's code and the command-line tool against the same cases. Everything else is verified by hand using the checks above; the pure logic in `src/lib/` and `components/lists.ts` would be the next place to add tests.
