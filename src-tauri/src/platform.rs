// What differs between a Mac and Linux: opening things, notifications, the accent colour, the installed fonts.
use crate::Shell;
use std::path::Path;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

fn spawn(cmd: &str, args: &[&str]) {
    let _ = Command::new(cmd).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
}

/// A web link in the default browser.
pub fn open_external(url: &str) {
    if cfg!(target_os = "macos") {
        spawn("open", &[url]);
    } else {
        spawn("xdg-open", &[url]);
    }
}

/// A folder (or file) in Finder or the file manager.
pub fn open_path(p: &Path) {
    let s = p.to_string_lossy();
    if cfg!(target_os = "macos") {
        spawn("open", &[&s]);
    } else {
        spawn("xdg-open", &[&s]);
    }
}

/// A file, selected in its folder.
pub fn reveal(p: &Path) {
    if cfg!(target_os = "macos") {
        spawn("open", &["-R", &p.to_string_lossy()]);
    } else {
        open_path(p.parent().unwrap_or(p));
    }
}

pub fn copy_text(text: &str) {
    let tool: Option<(&str, Vec<&str>)> = if cfg!(target_os = "macos") {
        Some(("pbcopy", vec![]))
    } else if std::env::var("WAYLAND_DISPLAY").is_ok() {
        Some(("wl-copy", vec![]))
    } else {
        Some(("xclip", vec!["-selection", "clipboard"]))
    };
    if let Some((cmd, args)) = tool {
        if let Ok(mut child) = Command::new(cmd).args(args).stdin(Stdio::piped()).spawn() {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
}

/// A task's reminder as a system notification.
pub fn notify(title: &str, body: &str) {
    if cfg!(target_os = "macos") {
        let quote = |s: &str| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
        let script = format!("display notification {} with title {}", quote(body), quote(title));
        spawn("osascript", &["-e", &script]);
    } else {
        spawn("notify-send", &["--app-name=Margin", title, body]);
    }
}

/// The accent colour chosen in the system's settings, as "#rrggbb" (macOS only; elsewhere there is none).
pub fn accent() -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let out = Command::new("defaults").args(["read", "-g", "AppleAccentColor"]).output().ok()?;
    let value = String::from_utf8_lossy(&out.stdout).trim().to_string();
    // No value is the default, blue. The numbers are the swatches in System Settings → Appearance.
    let hex = match value.as_str() {
        "-1" => "#8c8c8c",
        "0" => "#ff5257",
        "1" => "#f7821b",
        "2" => "#ffc600",
        "3" => "#62ba46",
        "5" => "#a550a7",
        "6" => "#f74f9e",
        _ => "#007aff",
    };
    Some(hex.to_string())
}

/// When the window comes forward, tell the page if the accent colour changed meanwhile.
pub fn check_accent(app: &AppHandle) {
    let now = accent();
    let shell = app.state::<Shell>();
    let mut last = shell.accent.lock().unwrap();
    if *last != now {
        *last = now.clone();
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.emit("accent", now);
        }
    }
}

/// The font families installed on this computer, for the font pickers in Settings.
pub fn font_families() -> Vec<String> {
    let mut names: Vec<String> = mac_fonts().unwrap_or_else(|| {
        let out = Command::new("fc-list").args([":", "family"]).output().map(|o| String::from_utf8_lossy(&o.stdout).to_string()).unwrap_or_default();
        out.lines().filter_map(|l| l.split(',').next()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
    });
    names.retain(|n| !n.starts_with('.'));
    names.sort_by_key(|a| a.to_lowercase());
    names.dedup();
    names
}

#[cfg(target_os = "macos")]
fn mac_fonts() -> Option<Vec<String>> {
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::TCFType;
    use core_foundation::string::CFString;
    #[link(name = "CoreText", kind = "framework")]
    extern "C" {
        fn CTFontManagerCopyAvailableFontFamilyNames() -> CFArrayRef;
    }
    // SAFETY: the function returns a new (+1) CFArray of CFStrings, which wrap_under_create_rule takes ownership of.
    let array: CFArray<CFString> = unsafe {
        let r = CTFontManagerCopyAvailableFontFamilyNames();
        if r.is_null() {
            return None;
        }
        CFArray::wrap_under_create_rule(r)
    };
    Some(array.iter().map(|s| s.to_string()).collect())
}

#[cfg(not(target_os = "macos"))]
fn mac_fonts() -> Option<Vec<String>> {
    None
}

/// Help → Command-Line Tool…: where margin-tasks is, and a link to it in ~/.local/bin (a folder the user owns, so no
/// password is needed).
pub fn command_line_tool(app: &AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let script = app
        .path()
        .resource_dir()
        .map(|d| d.join("tools").join("margin_tasks.py"))
        .ok()
        .filter(|p| p.exists())
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("tools").join("margin_tasks.py"));
    if !script.exists() {
        app.dialog().message(format!("The command-line tool is missing from this copy of Margin.\n\n{}", script.display())).kind(MessageDialogKind::Warning).blocking_show();
        return;
    }
    let home = dirs::home_dir().unwrap_or_default();
    let bin = home.join(".local").join("bin");
    let target = bin.join("margin-tasks");
    let command = format!("mkdir -p ~/.local/bin && ln -sf \"{}\" ~/.local/bin/margin-tasks", script.display());
    let linked = std::fs::canonicalize(&target).ok() == std::fs::canonicalize(&script).ok();
    let on_path = "If \"margin-tasks\" is not found afterwards, ~/.local/bin is not on your path yet. Add it once:\n  zsh or bash:  echo 'export PATH=\"$HOME/.local/bin:$PATH\"' >> ~/.zshrc\n  fish:  fish_add_path ~/.local/bin\nthen open a new Terminal window.";
    let detail = format!(
        "Lists the same tasks as the Tasks view, for scripts and automation. It only reads your notes and needs Python 3.\n\nRun it directly:\npython3 \"{}\" today\n\n{}\n\nThe link keeps working after Margin is updated.\n\n{}\n\nSee \"Tasks from the command line\" in the user guide for every option.",
        script.display(),
        if linked { "It is installed as \"margin-tasks\" in ~/.local/bin.".to_string() } else { format!("Install puts a link named \"margin-tasks\" in ~/.local/bin, a folder of your own, so no password is needed. The same thing as a command:\n{}", command) },
        on_path
    );
    let install = if linked { "Reinstall" } else { "Install" };
    let answer = app
        .dialog()
        .message(detail)
        .title("margin-tasks: your tasks in the terminal")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::YesNoCancelCustom(install.into(), "Copy Command".into(), "Close".into()))
        .blocking_show_with_result();
    use tauri_plugin_dialog::MessageDialogResult as R;
    match answer {
        R::Custom(ref c) if c == install => {}
        R::Yes => {}
        R::Custom(ref c) if c == "Copy Command" => return copy_text(&command),
        R::No => return copy_text(&command),
        _ => return,
    }
    let result = (|| -> Result<(), String> {
        std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
        // Replace an older link of ours, but never a real file someone put there.
        if let Ok(meta) = std::fs::symlink_metadata(&target) {
            if !meta.file_type().is_symlink() {
                return Err(format!("{} already exists and is not a link. Move it away and try again.", target.display()));
            }
            std::fs::remove_file(&target).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&script, &target).map_err(|e| e.to_string())?;
        Ok(())
    })();
    match result {
        Ok(()) => app.dialog().message(format!("Open a new Terminal window and run:\nmargin-tasks today\n\n{}", on_path)).title("Installed margin-tasks").blocking_show(),
        Err(e) => app.dialog().message(format!("{}\n\nYou can run this in Terminal instead:\n{}", e, command)).title("Could not install margin-tasks").kind(MessageDialogKind::Error).blocking_show(),
    };
}
