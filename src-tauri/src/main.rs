// Margin's desktop shell: runs the same file-backed server as `margin-web` inside the app and shows it in a native
// window, with a menu bar, a right-click menu, keys that work from any app, and a notes-folder picker.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod editor;
mod legacy;
mod menu;
mod platform;

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// When the process started, for the smoke test's timings.
static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
/// With MARGIN_SMOKE set, how long each stage of starting took.
pub fn mark(what: &str) {
    if std::env::var("MARGIN_SMOKE").is_ok() {
        println!("MARGIN_SMOKE {:>5} ms  {}", STARTED.get().map(|t| t.elapsed().as_millis()).unwrap_or(0), what);
    }
}

/// A fixed port keeps the app's origin stable, which is what the page's saved settings (local storage) are tied to.
const BASE_PORT: u16 = 43117;

pub struct Shell {
    pub origin: String,
    pub vault: PathBuf,
    /// The app's own folder: config.json (notes folder, window size, global keys), version history, the trash.
    pub profile: PathBuf,
    /// Started with VAULT_DIR set (tests): that folder wins over the saved one.
    pub vault_from_env: bool,
    /// Started with a profile of its own (--user-data-dir, a smoke test): the page's storage is kept apart too.
    pub isolated: bool,
    pub accelerators: Mutex<HashMap<String, String>>,
    pub global_status: Mutex<Map<String, Value>>,
    pub zoom: Mutex<f64>,
    /// What each item of the right-click menu on screen does, by its menu id.
    pub context: Mutex<HashMap<String, Value>>,
    /// The window's size and place when it was last neither maximized nor full screen.
    pub normal: Mutex<Option<(f64, f64, f64, f64)>>,
    pub accent: Mutex<Option<String>>,
}

pub fn read_config(profile: &Path) -> Map<String, Value> {
    std::fs::read_to_string(profile.join("config.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

pub fn write_config(profile: &Path, patch: Map<String, Value>) {
    let mut c = read_config(profile);
    for (k, v) in patch {
        c.insert(k, v);
    }
    let _ = std::fs::create_dir_all(profile);
    let _ = std::fs::write(profile.join("config.json"), serde_json::to_string_pretty(&Value::Object(c)).unwrap());
}

/// The platform's name as Node gives it, which is what the page expects.
pub fn platform_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

/// Send a command id (from the menu bar, a global key, a second launch) to the page, bringing the window forward.
pub fn send(app: &AppHandle, id: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("command", id);
    } else if id == "focus" {
        create_window(app);
    }
}

fn arg_value(name: &str) -> Option<String> {
    let prefix = format!("--{}=", name);
    std::env::args().find_map(|a| a.strip_prefix(&prefix).map(String::from))
}

/// The app's own folder: ~/Library/Application Support/Margin (the same as the Electron app's, so the notes folder,
/// version history and trash carry over), or --user-data-dir / MARGIN_PROFILE for a smoke test.
fn profile_dir() -> PathBuf {
    arg_value("user-data-dir").or_else(|| std::env::var("MARGIN_PROFILE").ok()).map(PathBuf::from).unwrap_or_else(margin_server::app_folder)
}

fn vault_dir(profile: &Path) -> (PathBuf, bool) {
    if let Ok(v) = std::env::var("VAULT_DIR") {
        return (margin_server::resolve(Path::new(&v)), true);
    }
    if let Some(Value::String(saved)) = read_config(profile).get("vaultDir") {
        if !saved.is_empty() {
            return (PathBuf::from(saved), false);
        }
    }
    // Run from the project folder: keep using the project's vault. Installed app: a folder in Documents.
    if cfg!(debug_assertions) {
        (Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("vault"), false)
    } else {
        (dirs::document_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_default()).join("Margin"), false)
    }
}

/// Start the built-in server on the first free port from 43117.
fn start_server(vault: PathBuf, data: PathBuf) -> margin_server::Running {
    let fixed: Option<u16> = std::env::var("PORT").ok().and_then(|p| p.parse().ok());
    tauri::async_runtime::block_on(async move {
        let mut last = None;
        for port in fixed.map(|p| p..p + 1).unwrap_or(BASE_PORT..BASE_PORT + 20) {
            match margin_server::start(margin_server::Options { vault: vault.clone(), data: data.clone(), port, api_only: false }).await {
                Ok(r) => return r,
                Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => last = Some(e),
                Err(e) => panic!("Margin could not start its server: {}", e),
            }
        }
        panic!("No free port for Margin's server: {:?}", last)
    })
}

/// What the page needs before its own code runs: that it is in the desktop app, and on which system.
fn init_script() -> String {
    format!("window.__MARGIN_DESKTOP__ = {{ platform: {} }};", json!(platform_name()))
}

fn is_external(url: &url::Url, origin: &str) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto") && !url.as_str().starts_with(origin)
}

pub fn create_window(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let origin = shell.origin.clone();
    let config = read_config(&shell.profile);
    let bounds = config.get("bounds").and_then(|b| b.as_object()).cloned();
    let maximized = config.get("maximized") == Some(&json!(true));
    let num = |k: &str| bounds.as_ref().and_then(|b| b.get(k)).and_then(|v| v.as_f64());
    let url = WebviewUrl::External(origin.parse().unwrap());
    let nav_app = app.clone();
    let nav_origin = origin.clone();
    let mut b = WebviewWindowBuilder::new(app, "main", url)
        .title("Margin")
        .inner_size(num("width").unwrap_or(1360.0), num("height").unwrap_or(880.0))
        .min_inner_size(720.0, 480.0)
        .visible(false)
        .background_color(tauri::window::Color(249, 249, 251, 255))
        .initialization_script(&init_script())
        // The page's own drag and drop (tasks, list items, files into a note) needs the browser's events.
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            if url.as_str().starts_with(&nav_origin) || url.scheme() == "about" || url.scheme() == "tauri" {
                return true;
            }
            // Web links open in the default browser; only the app itself loads in its window.
            if is_external(url, &nav_origin) {
                platform::open_external(url.as_str());
            }
            let _ = &nav_app;
            false
        });
    if shell.isolated {
        b = b.incognito(true);
    }
    if let (Some(x), Some(y)) = (num("x"), num("y")) {
        b = b.position(x, y);
    }
    #[cfg(target_os = "macos")]
    {
        b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(16.0, 15.0));
    }
    let win = match b.build() {
        Ok(w) => w,
        Err(e) => {
            eprintln!("Margin could not open its window: {}", e);
            return;
        }
    };
    *shell.normal.lock().unwrap() = match (num("x"), num("y"), num("width"), num("height")) {
        (Some(x), Some(y), Some(w), Some(h)) => Some((x, y, w, h)),
        _ => None,
    };
    // Shown once the page is there, to avoid a white flash; under Wayland (or a slow start) after two seconds anyway.
    let shown = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let show = {
        let win = win.clone();
        let shown = shown.clone();
        move || {
            if shown.swap(true, std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            if maximized {
                let _ = win.maximize();
            }
            let _ = win.show();
            let _ = win.set_focus();
        }
    };
    {
        let show = show.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(2));
            show();
        });
    }
    let handle = app.clone();
    let w2 = win.clone();
    win.on_window_event(move |e| match e {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => remember_normal(&handle, &w2),
        WindowEvent::CloseRequested { .. } => save_bounds(&handle, &w2),
        WindowEvent::Focused(true) => platform::check_accent(&handle),
        _ => {}
    });
    app.state::<PageShow>().0.lock().unwrap().replace(Box::new(show));
    // For tests: MARGIN_TEST_EVAL runs a script in the page a few seconds after it opens.
    if let Ok(js) = std::env::var("MARGIN_TEST_EVAL") {
        let w = win.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(4));
            let _ = w.eval(&js);
        });
    }
}

/// Called by the page once it has drawn itself.
pub struct PageShow(pub Mutex<Option<Box<dyn Fn() + Send>>>);

fn remember_normal(app: &AppHandle, win: &WebviewWindow) {
    if win.is_maximized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        return;
    }
    let scale = win.scale_factor().unwrap_or(1.0);
    if let (Ok(p), Ok(s)) = (win.outer_position(), win.inner_size()) {
        let p = p.to_logical::<f64>(scale);
        let s = s.to_logical::<f64>(scale);
        *app.state::<Shell>().normal.lock().unwrap() = Some((p.x, p.y, s.width, s.height));
    }
}

/// The normal size is kept, with whether it was maximized: saving a maximized window's size made it open oversized.
fn save_bounds(app: &AppHandle, win: &WebviewWindow) {
    let shell = app.state::<Shell>();
    let maximized = win.is_maximized().unwrap_or(false);
    let mut patch = Map::new();
    if let Some((x, y, w, h)) = *shell.normal.lock().unwrap() {
        patch.insert("bounds".into(), json!({ "x": x.round() as i64, "y": y.round() as i64, "width": w.round() as i64, "height": h.round() as i64 }));
    }
    patch.insert("maximized".into(), json!(maximized));
    write_config(&shell.profile, patch);
}

// ---------- the page's requests ----------

#[tauri::command]
fn page_ready(app: AppHandle, summary: Option<String>) {
    if let Some(show) = app.state::<PageShow>().0.lock().unwrap().as_ref() {
        show();
    }
    // For smoke tests: MARGIN_SMOKE=1 prints what the page reported and quits.
    if std::env::var("MARGIN_SMOKE").is_ok() {
        mark("page drawn");
        println!("MARGIN_SMOKE ok {}", summary.unwrap_or_default());
        app.exit(0);
    }
}

#[tauri::command]
fn set_shortcuts(app: AppHandle, map: Map<String, Value>) {
    let shell = app.state::<Shell>();
    *shell.accelerators.lock().unwrap() = map.into_iter().filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_string()))).collect();
    menu::build(&app);
}

const GLOBAL_IDS: [&str; 2] = ["captureTask", "capture"];

fn global_defaults() -> Map<String, Value> {
    let mac = cfg!(target_os = "macos");
    let mut m = Map::new();
    m.insert("captureTask".into(), json!(if mac { "Ctrl+Alt+Space" } else { "Mod+Alt+Space" }));
    m.insert("capture".into(), json!(if mac { "Ctrl+Alt+N" } else { "Mod+Alt+N" }));
    m
}

fn global_keys(profile: &Path) -> Map<String, Value> {
    let mut keys = global_defaults();
    if let Some(Value::Object(saved)) = read_config(profile).get("globalKeys") {
        for (k, v) in saved {
            keys.insert(k.clone(), v.clone());
        }
    }
    keys
}

/// The page's combo form ("Mod+Alt+N", "Ctrl+Alt+Space") as the system's: Mod is ⌘ on a Mac and Ctrl elsewhere.
fn to_hotkey(combo: &str) -> String {
    let parts: Vec<&str> = combo.split('+').collect();
    parts
        .iter()
        .enumerate()
        .map(|(i, p)| match *p {
            "" if i == parts.len() - 1 => "Plus".to_string(),
            "Mod" => "CommandOrControl".to_string(),
            "Ctrl" => "Control".to_string(),
            other => other.to_string(),
        })
        .collect::<Vec<_>>()
        .join("+")
}

fn register_global_keys(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut status = Map::new();
    for (id, combo) in global_keys(&shell.profile) {
        let combo = combo.as_str().unwrap_or("").to_string();
        if combo.is_empty() {
            status.insert(id, json!("off"));
            continue;
        }
        let target = id.clone();
        // Refused when another app (or the system) already holds the key, or it is not a key the system accepts.
        let ok = gs
            .on_shortcut(to_hotkey(&combo).as_str(), move |app, _sc, event| {
                if event.state == ShortcutState::Pressed {
                    send(app, &target);
                }
            })
            .is_ok();
        status.insert(id, json!(if ok { "on" } else { "refused" }));
    }
    *shell.global_status.lock().unwrap() = status;
}

fn global_keys_state(app: &AppHandle) -> Value {
    let shell = app.state::<Shell>();
    json!({ "keys": global_keys(&shell.profile), "defaults": global_defaults(), "status": *shell.global_status.lock().unwrap() })
}

#[tauri::command]
fn global_keys_get(app: AppHandle) -> Value {
    global_keys_state(&app)
}

#[tauri::command]
fn global_keys_set(app: AppHandle, id: String, combo: String) -> Value {
    if !GLOBAL_IDS.contains(&id.as_str()) {
        return global_keys_state(&app);
    }
    let profile = app.state::<Shell>().profile.clone();
    let mut saved = read_config(&profile).get("globalKeys").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    if global_defaults().get(&id) == Some(&json!(combo)) {
        saved.remove(&id);
    } else {
        saved.insert(id, json!(combo));
    }
    let mut patch = Map::new();
    patch.insert("globalKeys".into(), Value::Object(saved));
    write_config(&profile, patch);
    register_global_keys(&app);
    global_keys_state(&app)
}

#[tauri::command]
async fn choose_folder(app: AppHandle, title: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_title(title.unwrap_or_else(|| "Choose a folder".into())).blocking_pick_folder().map(|p| p.to_string()))
        .await
        .ok()
        .flatten()
}

/// Ask for a new notes folder and restart into it.
pub fn choose_vault_blocking(app: &AppHandle) -> bool {
    let shell = app.state::<Shell>();
    let picked = app.dialog().file().set_title("Choose your notes folder").set_directory(&shell.vault).blocking_pick_folder();
    let Some(picked) = picked.map(|p| p.to_string()) else { return false };
    if Path::new(&picked) == shell.vault {
        return false;
    }
    let mut patch = Map::new();
    patch.insert("vaultDir".into(), json!(picked));
    write_config(&shell.profile, patch);
    // Started with VAULT_DIR (testing), that folder wins over the saved one, so say so rather than restart into it again.
    if shell.vault_from_env {
        app.dialog()
            .message(format!("Margin was started with VAULT_DIR set, which takes precedence. Start it without VAULT_DIR to use {}.", picked))
            .title("The folder is saved for next time")
            .kind(MessageDialogKind::Info)
            .blocking_show();
        return false;
    }
    if let Some(win) = app.get_webview_window("main") {
        save_bounds(app, &win);
    }
    app.restart();
}

#[tauri::command]
async fn choose_vault(app: AppHandle) -> bool {
    tauri::async_runtime::spawn_blocking(move || choose_vault_blocking(&app)).await.unwrap_or(false)
}

#[tauri::command]
fn reveal_vault(app: AppHandle) {
    platform::open_path(&app.state::<Shell>().vault);
}

#[tauri::command]
fn reveal_file(app: AppHandle, path: String) {
    let vault = app.state::<Shell>().vault.clone();
    let file = margin_server::resolve(&vault.join(&path));
    if file.starts_with(&vault) && file != vault {
        platform::reveal(&file);
    }
}

#[tauri::command]
async fn open_in_editor(app: AppHandle, path: String, line: Option<f64>, command: Option<String>) -> Value {
    let vault = app.state::<Shell>().vault.clone();
    tauri::async_runtime::spawn_blocking(move || editor::open(&vault, &path, line.unwrap_or(1.0) as i64, command.as_deref().unwrap_or(""))).await.unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
fn print_page(webview: tauri::Webview) -> Result<(), String> {
    webview.print().map_err(|e| e.to_string())
}

#[tauri::command]
fn accent_color() -> Option<String> {
    platform::accent()
}

/// On Linux the title bar and the menu bar are GTK's, not the page's: the menu bar shows the window's background
/// through it, and GTK draws the title bar and the menu's text light or dark. The page says which appearance it has
/// ("light", "dark", or "system" when it follows the computer) and its background colour, so they match it.
#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, mode: String, color: Option<(u8, u8, u8)>) {
    if !cfg!(target_os = "linux") {
        return;
    }
    if let Some((r, g, b)) = color {
        let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
    }
    // "system" hands the choice back to the computer, so the page can still see it change.
    let theme = match mode.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    let _ = window.set_theme(theme);
}

#[tauri::command]
async fn fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(platform::font_families).await.unwrap_or_default()
}

#[tauri::command]
fn notify(id: String, title: String, body: String) {
    let _ = id;
    platform::notify(&title, &body);
}

#[tauri::command]
fn open_external(url: String) {
    if url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:") {
        platform::open_external(&url);
    }
}

#[tauri::command]
fn open_doc(app: AppHandle, page: String) {
    menu::open_doc(&app, &page);
}

/// The page's saved settings from the Electron app (its local storage), so they come across on first start.
#[tauri::command]
async fn legacy_storage(app: AppHandle) -> Map<String, Value> {
    let profile = app.state::<Shell>().profile.clone();
    tauri::async_runtime::spawn_blocking(move || legacy::read(&profile)).await.unwrap_or_default()
}

#[tauri::command]
fn context_menu(app: AppHandle, window: tauri::Window, ctx: Value) {
    menu::context(&app, &window, &ctx);
}

/// On a Chromebook's Linux (Crostini), the window is drawn through X11 (Wayland there never shows it), and without
/// GPU buffers, which Crostini usually lacks. Set before the toolkit starts. A GDK_BACKEND given by hand is kept.
fn prepare_linux() {
    if !cfg!(target_os = "linux") {
        return;
    }
    let crostini = Path::new("/opt/google/cros-containers").exists() || Path::new("/dev/.cros_milestone").exists();
    if !crostini {
        return;
    }
    let display = std::env::var("DISPLAY").unwrap_or_default();
    let number = display.split(':').nth(1).map(|n| n.split('.').next().unwrap_or("").to_string()).unwrap_or_default();
    let x_running = !number.is_empty() && Path::new(&format!("/tmp/.X11-unix/X{}", number)).exists();
    if !x_running {
        eprintln!("\n  Margin cannot reach the Linux environment's display (its X server is not running).\n  Right-click Terminal on the shelf, choose \"Shut down Linux\", then open Terminal and Margin again.\n");
    }
    if std::env::var("GDK_BACKEND").is_err() && x_running {
        std::env::set_var("GDK_BACKEND", "x11");
    }
    if std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").is_err() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    STARTED.get_or_init(std::time::Instant::now);
    prepare_linux();
    let isolated = arg_value("user-data-dir").is_some() || std::env::var("MARGIN_PROFILE").is_ok();
    let profile = profile_dir();
    let (vault, vault_from_env) = vault_dir(&profile);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| send(app, "focus")))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(PageShow(Mutex::new(None)))
        .setup(move |app| {
            // Version history and deleted notes are kept in this app's own folder.
            let data = std::env::var("MARGIN_DATA_DIR").map(PathBuf::from).unwrap_or_else(|_| profile.clone());
            mark("app ready");
            let running = start_server(vault.clone(), data);
            mark("server ready");
            let origin = format!("http://127.0.0.1:{}", running.addr.port());
            println!("\n  Margin is running at {}\n  Notes folder: {}\n", origin, running.vault.display());
            app.manage(Shell {
                origin,
                vault: running.vault,
                profile: profile.clone(),
                vault_from_env,
                isolated,
                accelerators: Mutex::new(menu::default_accelerators()),
                global_status: Mutex::new(Map::new()),
                zoom: Mutex::new(1.0),
                context: Mutex::new(HashMap::new()),
                normal: Mutex::new(None),
                accent: Mutex::new(platform::accent()),
            });
            menu::build(app.handle());
            create_window(app.handle());
            mark("window made");
            register_global_keys(app.handle());
            Ok(())
        })
        .on_menu_event(|app, event| menu::on_event(app, event.id().as_ref()))
        .invoke_handler(tauri::generate_handler![
            page_ready,
            set_shortcuts,
            global_keys_get,
            global_keys_set,
            choose_folder,
            choose_vault,
            reveal_vault,
            reveal_file,
            open_in_editor,
            print_page,
            accent_color,
            set_window_theme,
            fonts,
            notify,
            open_external,
            open_doc,
            legacy_storage,
            context_menu,
        ])
        .build(tauri::generate_context!())
        .expect("Margin could not start");

    app.run(|app, event| match event {
        // A Mac app stays open with no window; clicking it in the Dock opens one again.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows {
                if app.get_webview_window("main").is_some() {
                    send(app, "focus");
                } else {
                    create_window(app);
                }
            }
        }
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && cfg!(target_os = "macos") {
                api.prevent_exit();
            }
        }
        _ => {}
    });
}

