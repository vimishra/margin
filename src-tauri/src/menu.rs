// The menu bar, the right-click menu and the guide window.
//
// Shortcuts are handled by the page, so they can be changed in Settings; the menu shows the current keys, which the
// page reports (set_shortcuts). On a Mac the page sees a key before the menu does and takes the ones it handles, so
// the keys are shown there. On Linux the menu would take them first, so they are left off.
use crate::{choose_vault_blocking, platform, send, Shell};
use serde_json::{json, Value};
use std::collections::HashMap;
use tauri::menu::{IsMenuItem, Menu, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

pub fn default_accelerators() -> HashMap<String, String> {
    [
        ("search", "CmdOrCtrl+K"),
        ("back", "CmdOrCtrl+["),
        ("forward", "CmdOrCtrl+]"),
        ("home", "CmdOrCtrl+Shift+H"),
        ("daily", "CmdOrCtrl+D"),
        ("calendar", "CmdOrCtrl+Shift+L"),
        ("all", "CmdOrCtrl+Shift+A"),
        ("prevTab", "CmdOrCtrl+Shift+["),
        ("nextTab", "CmdOrCtrl+Shift+]"),
        ("closeTab", "CmdOrCtrl+W"),
        ("new", "CmdOrCtrl+N"),
        ("capture", "CmdOrCtrl+Shift+C"),
        ("captureTask", "CmdOrCtrl+Alt+C"),
        ("scratch", "CmdOrCtrl+Alt+N"),
        ("canvas", "CmdOrCtrl+Shift+N"),
        ("meeting", "CmdOrCtrl+Shift+M"),
        ("expdf", "CmdOrCtrl+P"),
        ("prefs", "CmdOrCtrl+,"),
        ("tasks", "CmdOrCtrl+Shift+T"),
        ("journal", "CmdOrCtrl+J"),
        ("h1", "CmdOrCtrl+1"),
        ("h2", "CmdOrCtrl+2"),
        ("h3", "CmdOrCtrl+3"),
        ("h4", "CmdOrCtrl+4"),
        ("h5", "CmdOrCtrl+5"),
        ("mdlink", "CmdOrCtrl+L"),
        ("foldToggle", "CmdOrCtrl+'"),
        ("fold", "CmdOrCtrl+Alt+Up"),
        ("unfold", "CmdOrCtrl+Alt+Down"),
    ]
    .into_iter()
    .map(|(a, b)| (a.to_string(), b.to_string()))
    .collect()
}

const SHOW_KEYS: bool = cfg!(target_os = "macos");

/// An Electron accelerator as Tauri reads one.
fn accelerator(acc: &str) -> String {
    acc.split('+').map(|p| if p == "Plus" { "=" } else { p }).collect::<Vec<_>>().join("+")
}

fn item(app: &AppHandle, id: &str, label: &str, acc: Option<&str>) -> MenuItem<Wry> {
    if SHOW_KEYS {
        if let Some(a) = acc.filter(|a| !a.is_empty()) {
            if let Ok(m) = MenuItemBuilder::with_id(id, label).accelerator(accelerator(a)).build(app) {
                return m;
            }
        }
    }
    MenuItemBuilder::with_id(id, label).build(app).unwrap()
}

/// A menu item that sends a command id to the page, with its current key.
fn cmd(app: &AppHandle, keys: &HashMap<String, String>, label: &str, id: &str) -> MenuItem<Wry> {
    item(app, &format!("cmd:{}", id), label, keys.get(id).map(|s| s.as_str()))
}

/// A formatting command with no app-wide shortcut: sent to the note's editor, as from the right-click menu.
fn fmt(app: &AppHandle, label: &str, kind: &str, acc: Option<&str>) -> MenuItem<Wry> {
    item(app, &format!("fmt:{}", kind), label, acc)
}

fn own(app: &AppHandle, id: &str, label: &str, acc: Option<&str>) -> MenuItem<Wry> {
    item(app, id, label, acc)
}

fn sub(app: &AppHandle, title: &str, items: Vec<Box<dyn IsMenuItem<Wry>>>) -> Submenu<Wry> {
    let mut b = SubmenuBuilder::new(app, title);
    for i in &items {
        b = b.item(i.as_ref());
    }
    b.build().unwrap()
}

fn sep(app: &AppHandle) -> Box<dyn IsMenuItem<Wry>> {
    Box::new(PredefinedMenuItem::separator(app).unwrap())
}

macro_rules! items {
    ($($e:expr),* $(,)?) => { vec![$(Box::new($e) as Box<dyn IsMenuItem<Wry>>),*] };
}

pub fn build(app: &AppHandle) {
    let keys = app.state::<Shell>().accelerators.lock().unwrap().clone();
    let k = &keys;
    let mac = cfg!(target_os = "macos");
    let mut top: Vec<Submenu<Wry>> = Vec::new();
    if mac {
        top.push(sub(
            app,
            "Margin",
            items![
                PredefinedMenuItem::about(app, Some("About Margin"), None).unwrap(),
                PredefinedMenuItem::separator(app).unwrap(),
                cmd(app, k, "Settings…", "prefs"),
                PredefinedMenuItem::separator(app).unwrap(),
                PredefinedMenuItem::services(app, None).unwrap(),
                PredefinedMenuItem::separator(app).unwrap(),
                PredefinedMenuItem::hide(app, None).unwrap(),
                PredefinedMenuItem::hide_others(app, None).unwrap(),
                PredefinedMenuItem::show_all(app, None).unwrap(),
                PredefinedMenuItem::separator(app).unwrap(),
                own(app, "quit", "Quit Margin", Some("CmdOrCtrl+Q")),
            ],
        ));
    }
    let mut file = items![
        cmd(app, k, "New Note", "new"),
        cmd(app, k, "New Canvas", "canvas"),
        cmd(app, k, "New Scratch Note", "scratch"),
        cmd(app, k, "New Meeting Note", "meeting"),
        cmd(app, k, "New Person Note", "person"),
        cmd(app, k, "New from Template…", "template"),
        cmd(app, k, "New Research Note", "article"),
        cmd(app, k, "New Notebook", "folder"),
    ];
    file.push(sep(app));
    file.extend(items![cmd(app, k, "Quick Capture", "capture"), cmd(app, k, "Quick Task", "captureTask")]);
    file.push(sep(app));
    file.extend(items![cmd(app, k, "Export as PDF…", "expdf"), cmd(app, k, "Export as Markdown", "exmd"), cmd(app, k, "Export as HTML", "exhtml"), cmd(app, k, "Export as Word", "exdoc")]);
    file.push(sep(app));
    file.extend(items![cmd(app, k, "Open in External Editor", "externalEditor")]);
    file.push(sep(app));
    file.extend(items![
        cmd(app, k, "Import from Obsidian…", "import"),
        own(app, "vault:choose", "Choose Notes Folder…", None),
        own(app, "vault:reveal", if mac { "Show Notes Folder in Finder" } else { "Open Notes Folder" }, None),
    ]);
    file.push(sep(app));
    file.extend(items![cmd(app, k, "Close Tab", "closeTab"), own(app, "window:close", "Close Window", Some("CmdOrCtrl+Shift+W"))]);
    if !mac {
        file.push(sep(app));
        file.extend(items![cmd(app, k, "Settings…", "prefs"), own(app, "quit", "Quit", Some("CmdOrCtrl+Q"))]);
    }
    top.push(sub(app, "File", file));

    // Undo goes through the page first: right after a move (a task to a day or a note) it undoes the move;
    // otherwise the page does the ordinary undo of the field or editor.
    top.push(sub(
        app,
        "Edit",
        items![
            own(app, "cmd:appUndo", "Undo", Some("CmdOrCtrl+Z")),
            PredefinedMenuItem::redo(app, None).unwrap(),
            PredefinedMenuItem::separator(app).unwrap(),
            PredefinedMenuItem::cut(app, None).unwrap(),
            PredefinedMenuItem::copy(app, None).unwrap(),
            PredefinedMenuItem::paste(app, None).unwrap(),
            PredefinedMenuItem::select_all(app, None).unwrap(),
            PredefinedMenuItem::separator(app).unwrap(),
            own(app, "find", "Find…", Some("CmdOrCtrl+F")),
        ],
    ));

    let mut format = items![
        fmt(app, "Bold", "bold", Some("CmdOrCtrl+B")),
        fmt(app, "Italic", "italic", Some("CmdOrCtrl+I")),
        fmt(app, "Strikethrough", "strike", None),
        cmd(app, k, "Highlight", "highlight"),
        fmt(app, "Inline Code", "code", None),
    ];
    format.push(sep(app));
    format.extend(items![cmd(app, k, "Heading 1", "h1"), cmd(app, k, "Heading 2", "h2"), cmd(app, k, "Heading 3", "h3"), cmd(app, k, "Heading 4", "h4"), cmd(app, k, "Heading 5", "h5")]);
    format.push(sep(app));
    format.extend(items![
        cmd(app, k, "Bulleted List", "bullet"),
        cmd(app, k, "Numbered List", "numbered"),
        cmd(app, k, "Task List", "task"),
        fmt(app, "Quote", "quote", None),
        fmt(app, "Code Block", "codeblock", None),
    ]);
    format.push(sep(app));
    format.extend(items![
        fmt(app, "Link to a Note", "wikilink", Some("CmdOrCtrl+Shift+K")),
        cmd(app, k, "Web Link", "mdlink"),
        fmt(app, "Table", "table", None),
        fmt(app, "Math", "math", None),
        fmt(app, "Divider", "divider", None),
    ]);
    format.push(sep(app));
    format.extend(items![fmt(app, "Today's Date", "date", None), fmt(app, "Current Time", "time", None)]);
    format.push(sep(app));
    format.extend(items![
        cmd(app, k, "Tick or Untick Task", "done"),
        cmd(app, k, "Cancel or Reopen Task", "taskCancel"),
        cmd(app, k, "Move Task to Today", "taskToday"),
        cmd(app, k, "Task When…", "taskWhen"),
        cmd(app, k, "Task Due Date…", "taskDue"),
        cmd(app, k, "Change Task Priority", "taskPriority"),
        cmd(app, k, "Move Task to a Note", "taskMove"),
        cmd(app, k, "Move Task to a Note You Pick…", "taskMoveTo"),
        cmd(app, k, "Move Task to a Day's Note…", "taskToDay"),
    ]);
    format.push(sep(app));
    format.extend(items![
        cmd(app, k, "Fold or Unfold", "foldToggle"),
        cmd(app, k, "Fold", "fold"),
        cmd(app, k, "Unfold", "unfold"),
        cmd(app, k, "Fold All", "foldAll"),
        cmd(app, k, "Unfold All", "unfoldAll"),
        cmd(app, k, "Fold Below This Level", "foldBelow"),
        cmd(app, k, "Fold to Level 1", "foldLevel1"),
        cmd(app, k, "Fold to Level 2", "foldLevel2"),
        cmd(app, k, "Fold to Level 3", "foldLevel3"),
    ]);
    top.push(sub(app, "Format", format));

    let mut view = items![cmd(app, k, "Toggle Sidebar", "sidebar"), cmd(app, k, "Toggle Backlinks Pane", "pane"), cmd(app, k, "Switch Writing / Reading", "mode")];
    view.push(sep(app));
    view.extend(items![
        own(app, "zoom:reset", "Actual Size", Some("CmdOrCtrl+0")),
        own(app, "zoom:in", "Zoom In", Some("CmdOrCtrl+=")),
        own(app, "zoom:out", "Zoom Out", Some("CmdOrCtrl+-")),
    ]);
    view.push(sep(app));
    view.extend(items![PredefinedMenuItem::fullscreen(app, None).unwrap()]);
    view.push(sep(app));
    view.extend(items![own(app, "reload", "Reload", Some("CmdOrCtrl+Alt+R")), own(app, "devtools", "Toggle Developer Tools", Some(if mac { "Alt+Cmd+I" } else { "Ctrl+Shift+I" }))]);
    top.push(sub(app, "View", view));

    let mut go = items![cmd(app, k, "Search and Switch…", "search")];
    go.push(sep(app));
    go.extend(items![cmd(app, k, "Back", "back"), cmd(app, k, "Forward", "forward")]);
    go.push(sep(app));
    go.extend(items![
        cmd(app, k, "Home", "home"),
        cmd(app, k, "Today's Daily Note", "daily"),
        cmd(app, k, "Journal", "journal"),
        cmd(app, k, "Calendar", "calendar"),
        cmd(app, k, "All Notes", "all"),
        cmd(app, k, "Tasks", "tasks"),
        cmd(app, k, "Research", "research"),
        cmd(app, k, "Scratch", "goscratch"),
    ]);
    go.push(sep(app));
    go.extend(items![cmd(app, k, "Previous Tab", "prevTab"), cmd(app, k, "Next Tab", "nextTab"), cmd(app, k, "Switch to the Other Pane", "otherPane")]);
    top.push(sub(app, "Go", go));

    // No "Close" here: ⌘W belongs to Close Tab unless the user reassigns it.
    top.push(sub(app, "Window", items![PredefinedMenuItem::minimize(app, None).unwrap(), PredefinedMenuItem::maximize(app, Some("Zoom")).unwrap()]));

    let mut help = items![
        own(app, "doc:user-guide", "User Guide", None),
        own(app, "doc:operations", "Theory of Operations", None),
        own(app, "doc:triage", "Triage Guide", None),
        own(app, "doc:design", "Design Guide", None),
        own(app, "guides", "Printable Guides…", None),
    ];
    help.push(sep(app));
    help.extend(items![cmd(app, k, "Keyboard Shortcuts", "help")]);
    help.push(sep(app));
    help.extend(items![own(app, "cli", "Command-Line Tool…", None)]);
    top.push(sub(app, "Help", help));

    let refs: Vec<&dyn IsMenuItem<Wry>> = top.iter().map(|s| s as &dyn IsMenuItem<Wry>).collect();
    if let Ok(menu) = Menu::with_items(app, &refs) {
        let _ = app.set_menu(menu);
    }
}

fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

pub fn on_event(app: &AppHandle, id: &str) {
    if let Some(c) = id.strip_prefix("cmd:") {
        return send(app, c);
    }
    if let Some(kind) = id.strip_prefix("fmt:") {
        if let Some(w) = main_window(app) {
            let _ = w.emit("context-action", json!({ "type": "format", "kind": kind }));
        }
        return;
    }
    if let Some(page) = id.strip_prefix("doc:") {
        return open_doc(app, page);
    }
    if id.starts_with("ctx:") {
        let action = app.state::<Shell>().context.lock().unwrap().get(id).cloned();
        if let Some(a) = action {
            context_action(app, &a);
        }
        return;
    }
    let zoom = |f: &dyn Fn(f64) -> f64| {
        let shell = app.state::<Shell>();
        let mut z = shell.zoom.lock().unwrap();
        *z = f(*z).clamp(0.3, 3.0);
        if let Some(w) = main_window(app) {
            let _ = w.set_zoom(*z);
        }
    };
    match id {
        "quit" => {
            if let Some(w) = main_window(app) {
                crate::save_bounds(app, &w);
            }
            app.exit(0)
        }
        "find" => {
            // Find in whatever is in front: the guide in the guide window, or the note or list in the main window.
            if app.get_webview_window("guide").is_some_and(|g| g.is_focused().unwrap_or(false)) {
                find_in_guide(app);
            } else {
                send(app, "find");
            }
        }
        "vault:choose" => {
            let app = app.clone();
            std::thread::spawn(move || choose_vault_blocking(&app));
        }
        "vault:reveal" => platform::open_path(&app.state::<Shell>().vault),
        "window:close" => {
            if let Some(w) = app.get_webview_window("guide").filter(|g| g.is_focused().unwrap_or(false)).or_else(|| main_window(app)) {
                let _ = w.close();
            }
        }
        "zoom:reset" => zoom(&|_| 1.0),
        "zoom:in" => zoom(&|z| z + 0.1),
        "zoom:out" => zoom(&|z| z - 0.1),
        "reload" => {
            if let Some(w) = main_window(app) {
                let _ = w.eval("location.reload()");
            }
        }
        "devtools" => {
            if let Some(w) = main_window(app) {
                if w.is_devtools_open() {
                    w.close_devtools();
                } else {
                    w.open_devtools();
                }
            }
        }
        "guides" => printable_guides(app),
        "cli" => {
            let app = app.clone();
            std::thread::spawn(move || platform::command_line_tool(&app));
        }
        _ => {}
    }
}

/// The guides open in a window of their own, reused between them.
pub fn open_doc(app: &AppHandle, page: &str) {
    if !page.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
        return;
    }
    let origin = app.state::<Shell>().origin.clone();
    let url = format!("{}/docs/{}.html", origin, page);
    if let Some(w) = app.get_webview_window("guide") {
        let _ = w.navigate(url.parse().unwrap());
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let docs = format!("{}/docs/", origin);
    let _ = tauri::WebviewWindowBuilder::new(app, "guide", tauri::WebviewUrl::External(url.parse().unwrap()))
        .title("Margin")
        .inner_size(940.0, 860.0)
        .min_inner_size(480.0, 360.0)
        .on_navigation(move |u| {
            if u.as_str().starts_with(&docs) {
                return true;
            }
            if matches!(u.scheme(), "http" | "https" | "mailto") {
                platform::open_external(u.as_str());
            }
            false
        })
        .build();
}

fn find_in_guide(app: &AppHandle) {
    let run = "window.marginFind && window.marginFind()";
    match app.get_webview_window("guide") {
        Some(w) => {
            let _ = w.show();
            let _ = w.set_focus();
            let _ = w.eval(run);
        }
        None => {
            open_doc(app, "user-guide");
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1200));
                if let Some(w) = app.get_webview_window("guide") {
                    let _ = w.eval(run);
                }
            });
        }
    }
}

/// The folder of HTML and PDF copies of the guides, for printing. It ships inside the app.
fn printable_guides(app: &AppHandle) {
    let dir = app.path().resource_dir().map(|d| d.join("Documentation")).ok().filter(|d| d.exists()).or_else(|| {
        let dev = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("build").join("Documentation");
        // The build makes this folder, empty, when the guides have not been printed (build.rs).
        std::fs::read_dir(&dev).map(|mut d| d.next().is_some()).unwrap_or(false).then_some(dev)
    });
    match dir {
        Some(d) => platform::open_path(&d),
        None => {
            use tauri_plugin_dialog::DialogExt;
            app.dialog()
                .message("They come with the installed app. When running from the source folder, make them with: npm run docs:pdf")
                .title("The printable guides are not here")
                .show(|_| {});
        }
    }
}

fn context_action(app: &AppHandle, a: &Value) {
    match a.get("kind").and_then(|k| k.as_str()) {
        Some("page") => {
            if let Some(w) = main_window(app) {
                let _ = w.emit("context-action", a.get("action").cloned().unwrap_or(Value::Null));
            }
        }
        Some("openLink") => {
            if let Some(u) = a.get("url").and_then(|u| u.as_str()) {
                platform::open_external(u);
            }
        }
        Some("copyLink") => {
            if let Some(u) = a.get("url").and_then(|u| u.as_str()) {
                platform::copy_text(u);
            }
        }
        Some("inspect") => {
            if let Some(w) = main_window(app) {
                w.open_devtools();
            }
        }
        _ => {}
    }
}

/// The right-click menu, from what the page says is under the pointer (see src/desktop.ts).
pub fn context(app: &AppHandle, window: &tauri::Window, ctx: &Value) {
    let shell = app.state::<Shell>();
    let keys = shell.accelerators.lock().unwrap().clone();
    let mut actions: HashMap<String, Value> = HashMap::new();
    let mut n = 0;
    let mut action = |label: &str, acc: Option<&str>, a: Value| -> MenuItem<Wry> {
        n += 1;
        let id = format!("ctx:{}", n);
        actions.insert(id.clone(), a);
        item(app, &id, label, acc)
    };
    let page = |a: Value| json!({ "kind": "page", "action": a });
    let format = |kind: &str| page(json!({ "type": "format", "kind": kind }));
    let mut items: Vec<Option<Box<dyn IsMenuItem<Wry>>>> = Vec::new();
    let separator = |items: &mut Vec<Option<Box<dyn IsMenuItem<Wry>>>>| items.push(None);

    // On a task line (or a selection of tasks), what can be done to the task comes first.
    if let Some(t) = ctx.get("tasks").filter(|t| t.is_object()) {
        let several = if t.get("count").and_then(|c| c.as_u64()).unwrap_or(1) > 1 { " Tasks" } else { "" };
        let acc = |k: &str| keys.get(k).cloned();
        if t.get("allCancelled") == Some(&json!(true)) {
            items.push(Some(Box::new(action(&format!("Reopen{}", if several.is_empty() { " Task" } else { several }), acc("taskCancel").as_deref(), format("taskCancel")))));
        } else {
            let done = if t.get("allDone") == Some(&json!(true)) { "Mark as Not Done" } else { "Mark as Done" };
            items.push(Some(Box::new(action(done, acc("done").as_deref(), format("done")))));
            items.push(Some(Box::new(action(&format!("Cancel{}", if several.is_empty() { " Task" } else { several }), acc("taskCancel").as_deref(), format("taskCancel")))));
        }
        separator(&mut items);
        for (label, kind) in [
            ("Move to Today", "taskToday"),
            ("When…", "taskWhen"),
            ("Due Date…", "taskDue"),
            ("Change Priority", "taskPriority"),
            ("Move to a Note", "taskMove"),
            ("Move to a Note You Pick…", "taskMoveTo"),
            ("Move to a Day's Note…", "taskToDay"),
        ] {
            items.push(Some(Box::new(action(label, acc(kind).as_deref(), format(kind)))));
        }
        separator(&mut items);
    }
    if let Some(note) = ctx.get("note").and_then(|n| n.as_str()).filter(|n| !n.is_empty()) {
        items.push(Some(Box::new(action(&format!("Open “{}”", note), None, page(json!({ "type": "open", "target": note }))))));
        items.push(Some(Box::new(action("Open to the Side", None, page(json!({ "type": "open", "target": note, "side": true }))))));
        separator(&mut items);
    }
    if let Some(link) = ctx.get("href").and_then(|n| n.as_str()).filter(|n| !n.is_empty()) {
        let url = if link.contains(':') { link.to_string() } else { format!("{}/{}", shell.origin, link.trim_start_matches('/')) };
        items.push(Some(Box::new(action("Open Link", None, json!({ "kind": "openLink", "url": url })))));
        items.push(Some(Box::new(action("Copy Link", None, json!({ "kind": "copyLink", "url": link })))));
        separator(&mut items);
    }
    let selection = ctx.get("selection").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
    if !selection.is_empty() {
        let chars: Vec<char> = selection.chars().collect();
        let short = if chars.len() > 28 { format!("{}…", chars[..27].iter().collect::<String>()) } else { selection.clone() };
        let query: String = chars.iter().take(80).collect();
        items.push(Some(Box::new(action(&format!("Search Notes for “{}”", short), None, page(json!({ "type": "search", "query": query }))))));
        separator(&mut items);
    }
    let editable = ctx.get("editable") == Some(&json!(true));
    if editable {
        items.push(Some(Box::new(PredefinedMenuItem::cut(app, None).unwrap())));
        items.push(Some(Box::new(PredefinedMenuItem::copy(app, None).unwrap())));
        items.push(Some(Box::new(PredefinedMenuItem::paste(app, None).unwrap())));
        items.push(Some(Box::new(PredefinedMenuItem::select_all(app, None).unwrap())));
    } else if !selection.is_empty() {
        items.push(Some(Box::new(PredefinedMenuItem::copy(app, None).unwrap())));
    }
    if ctx.get("editor") == Some(&json!(true)) {
        separator(&mut items);
        let acc = |k: &str| keys.get(k).cloned();
        let fmt_sub = sub(
            app,
            "Format",
            items![
                action("Bold", Some("CmdOrCtrl+B"), format("bold")),
                action("Italic", Some("CmdOrCtrl+I"), format("italic")),
                action("Strikethrough", None, format("strike")),
                action("Highlight", acc("highlight").as_deref(), format("highlight")),
                action("Inline Code", None, format("code")),
            ],
        );
        let mut para: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();
        for (label, kind) in [("Heading 1", "h1"), ("Heading 2", "h2"), ("Heading 3", "h3"), ("Heading 4", "h4"), ("Heading 5", "h5")] {
            para.push(Box::new(action(label, acc(kind).as_deref(), format(kind))));
        }
        para.push(Box::new(PredefinedMenuItem::separator(app).unwrap()));
        for (label, kind) in [
            ("Bulleted List", "bullet"),
            ("Numbered List", "numbered"),
            ("Task List", "task"),
            ("Tick or Untick Task", "done"),
            ("Cancel or Reopen Task", "taskCancel"),
            ("Quote", "quote"),
            ("Code Block", "codeblock"),
        ] {
            para.push(Box::new(action(label, acc(kind).as_deref(), format(kind))));
        }
        let para_sub = sub(app, "Paragraph", para);
        let insert_sub = sub(
            app,
            "Insert",
            items![
                action("Link to a Note", Some("CmdOrCtrl+Shift+K"), format("wikilink")),
                action("Web Link", acc("mdlink").as_deref(), format("link")),
                action("Table", None, format("table")),
                action("Math", None, format("math")),
                action("Divider", None, format("divider")),
                action("Today's Date", None, format("date")),
                action("Current Time", None, format("time")),
            ],
        );
        items.push(Some(Box::new(fmt_sub)));
        items.push(Some(Box::new(para_sub)));
        items.push(Some(Box::new(insert_sub)));
    }
    if cfg!(debug_assertions) {
        separator(&mut items);
        items.push(Some(Box::new(action("Inspect Element", None, json!({ "kind": "inspect" })))));
    }
    *shell.context.lock().unwrap() = actions;
    // No doubled, leading or trailing dividers.
    let mut tidy: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();
    let mut pending = false;
    for i in items {
        match i {
            None => pending = !tidy.is_empty(),
            Some(i) => {
                if pending {
                    tidy.push(Box::new(PredefinedMenuItem::separator(app).unwrap()));
                    pending = false;
                }
                tidy.push(i);
            }
        }
    }
    if tidy.is_empty() {
        return;
    }
    let refs: Vec<&dyn IsMenuItem<Wry>> = tidy.iter().map(|b| b.as_ref()).collect();
    if let Ok(menu) = Menu::with_items(app, &refs) {
        let _ = window.popup_menu(&menu);
    }
}

