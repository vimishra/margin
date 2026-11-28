# Margin conformance tests

Checks any build of Margin against the behaviour its specification describes, so two builds made from the same
specification (this one, and one made by another team or another coding agent) can be compared on equal terms.

The tests know nothing about how a build is made. They use only what the specification itself fixes:

- **the files** in the notes folder (section 3): what a note looks like on disk after the app has saved it, renamed
  it or deleted it;
- **the browser version** (section 2: port 4321, `VAULT_DIR`): its addresses (section 4.3, `#/note/<id>`, `#/tasks`
  and the rest), its keys (the browser column of section 16.1), and the text on the screen;
- **the command-line tool** `margin-tasks` (section 19): its lists, options, JSON fields and exit codes.

Every expected answer was worked out by hand from the specification, never recorded from a program's output. Each
check names the section it tests, so a failure points at a requirement rather than at anybody's code.

## What you need

- Node 22 or later (for its built-in WebSocket). Nothing is installed: the suite has no dependencies.
- Google Chrome or Chromium (set `CHROME` to its path if it is somewhere unusual). It runs headless, out of sight.
- The build: a command that starts its browser version, and a command that runs its `margin-tasks`.

## Running it

From the folder of the build under test:

```bash
node path/to/conformance/run.mjs --web "COMMAND THAT STARTS THE BROWSER VERSION" --cli "COMMAND THAT RUNS margin-tasks" --name "Build name"
```

For this repository (Tauri build):

```bash
npx vite build && cargo build --release -p margin-web
node conformance/run.mjs --web "target/release/margin-web" --cli "python3 tools/margin_tasks.py" --name "Margin (Tauri)"
```

For another build, give its own commands, for example `--web "npm run serve"` or `--web "./bin/margin-server"`, and
`--cli "./margin-tasks"` or `--cli "python3 tools/margin_tasks.py"`. Use `--cwd DIR` to run them from another folder.

The `--web` command is started fresh for each group of tests, on a new scratch notes folder, with:

- `VAULT_DIR` set to that folder and `PORT` to 4321 (as the specification says);
- `HOME` (and the per-user data folders that follow from it) pointing into a scratch folder too, so the build's own
  data (version history, trash, settings) can never land beside your real ones. Cargo, rustup, npm and nvm keep
  their real places, so commands like `npm run serve` still work;
- `MARGIN_TODOIST_API` pointing at nothing, so no test can reach Todoist.

It must serve the app at `http://127.0.0.1:4321/` within 90 seconds. Port 4321 must be free (stop `npm run dev`).
Nothing in your real notes folder is read or written.

### Options

| Option | |
| --- | --- |
| `--only cli,files,editor,tasks,capture,app,speed,look` | run some groups only |
| `--grep TEXT` | only checks whose name contains TEXT |
| `--port N` | if the build listens elsewhere |
| `--out DIR` | where the report goes (default `./conformance-report`) |
| `--keep` | keep the scratch folders, to look at what the build wrote |

## The groups

| Group | Checks | Sections |
| --- | --- | --- |
| **cli** | every list for a fixed day (2026-10-07): exactly the right tasks, in the right order; every JSON field; parsing of priority, planned, someday, due, done, cancelled, tags, repeat, reminder; heading, note, notebook and line; narrowing by tag, priority, notebook, note, source and dates; `--count`, `--paths`, `--csv`, `--limit`, `--sort`, `--reverse`; `MARGIN_VAULT`; exit codes; that it never writes | 12.1, 12.4, 19 |
| **files** | typing saves; id and created kept, updated changed; unknown keys survive; key order; the title key only when needed; renaming with F2 renames the file and rewrites links; deleting; nothing stray left behind; files without front matter; hidden folders; a change made by another program shows; a save over a newer file is refused with "changed outside Margin", and **Use mine** saves it | 2.2, 3, 13, 21 |
| **editor** | Mod+Enter ticks with `@done(today)` and unticks; ticked tasks sink; repeating tasks come back with the next date; Mod+Alt+Enter cancels; the priority key; move to today; live preview hides syntax off the cursor line; Tab and Shift+Tab; Alt+Down; `[[` completion writes a link; Mod+Z; backlinks; Mod+E | 5, 6.4, 12.2–12.3d, 21 |
| **tasks** | Inbox, Today, Upcoming, Anytime, Someday and Logbook show exactly their tasks for the real date; planned-yesterday is in Today, not Overdue; the app and `margin-tasks` give the same lists; the Tasks view from the keyboard only (Alt+I, 1, ↓, x; number keys) | 12.4, 12.5, 21 |
| **capture** | Alt+D makes today's daily note from the template; unfinished Top 3 carried over; Quick capture to today's note (a line, or a card when the day is a canvas); a captured task stays a task; Quick task to the Inbox note with date words turned into dates; Alt+N | 9.1, 9.2, 11.1, 21 |
| **app** | starter notes on first run; the server's fixed addresses (`/api/state`, `/files/` with hidden files refused, `/docs/`); ⌘K search; Settings search; every view opens without errors; light and dark; no requests to any other host | 2.1, 3.1, 4.3, 7, 15, 17, 21 |
| **speed** | on a generated folder as the brief describes (2,000 notes, about 20 MB, about 5,000 tasks, 300 daily notes, four of 5,000+ lines): load to an editable note, opening notes, typing, search per keystroke, switching task lists, memory, and `margin-tasks` over the folder | brief |
| **look** | Home, a note with most kinds of markdown, Tasks and Calendar, in light and dark, at 2× (in the report, to compare by eye); ligatures and kerning on; line height steady as syntax shows and hides | 17, brief |

## The report

`conformance-report/report.html` shows the score, the speed table against the brief's budgets, every check with its
section (failures in full, with a screenshot of the screen at that moment), and the screens side by side.
`results.json` holds the same for comparing two runs. The exit status is 0 only when every check passes.

The speed numbers are taken in the browser version, driven from outside, which adds a little time of its own, so a
speed check fails only when a measurement is more than three times its budget; the table shows each against its
budget plainly. Run the same machine, the same Chrome, and nothing heavy alongside when comparing builds.

## What it cannot check

These need a person (or a desktop-automation tool) and are not covered: the desktop app's own window, menus, right-click
menu, global hotkeys, folder picker, notifications and PDF export; drag and drop; IME, right-to-left editing and spell
checking; font quality judged by eye (the screens are in the report for that); the canvas; and anything that depends on
Todoist or Bear. Section 21's checklist is the guide for checking those by hand.

## Comparing two builds

Run the suite once per build with the same options and a different `--name` and `--out`, then open both reports:

```bash
node conformance/run.mjs --web "target/release/margin-web" --cli "python3 tools/margin_tasks.py" --name "Claude" --out report-claude
node conformance/run.mjs --cwd ../margin-antigravity --web "..." --cli "..." --name "Antigravity" --out report-antigravity
```
