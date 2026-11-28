// Open a note in the editor of the owner's choice (Settings → General → External editor), at a line.
//
// The command is a template such as `neomacsclient -n +{line} {file}` or `code -g {file}:{line}`. It is split into
// words here and started directly, never through a shell, so a note's path cannot inject anything. An app started
// from Finder or the Dock has only a minimal PATH, so the login shell's PATH (where Homebrew and ~/.local/bin are)
// is looked up once and used.
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

pub const DEFAULT_EDITOR: &str = "neomacsclient -n +{line} {file}";

/// Split a command into words: spaces separate them, quotes ('…' or "…") keep spaces inside one, \ escapes a character.
pub fn split_command(command: &str) -> Vec<String> {
    let chars: Vec<char> = command.chars().collect();
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote: Option<char> = None;
    let mut started = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else if ch == '\\' && q == '"' && i + 1 < chars.len() {
                i += 1;
                word.push(chars[i]);
            } else {
                word.push(ch);
            }
        } else if ch == '"' || ch == '\'' {
            quote = Some(ch);
            started = true;
        } else if ch == '\\' && i + 1 < chars.len() {
            i += 1;
            word.push(chars[i]);
            started = true;
        } else if ch.is_whitespace() {
            if started {
                words.push(std::mem::take(&mut word));
            }
            word.clear();
            started = false;
        } else {
            word.push(ch);
            started = true;
        }
        i += 1;
    }
    if started {
        words.push(word);
    }
    words
}

/// The words to run: {file} and {line} filled in; the file added at the end when the command does not mention it.
pub fn editor_args(template: &str, file: &str, line: i64) -> Vec<String> {
    let mut words = split_command(if template.trim().is_empty() { DEFAULT_EDITOR } else { template });
    if !words.iter().any(|w| w.contains("{file}")) {
        words.push("{file}".into());
    }
    words.into_iter().map(|w| w.replace("{file}", file).replace("{line}", &line.to_string())).collect()
}

/// PATH as the owner's login shell sets it, with the usual places for command-line tools added.
fn search_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        // printenv works the same in zsh, bash and fish (fish's own `echo $PATH` separates with spaces).
        let from_shell = Command::new(&shell)
            .args(["-l", "-c", "printenv PATH"])
            .stdin(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().lines().last().unwrap_or("").to_string())
            .unwrap_or_default();
        let home = dirs::home_dir().unwrap_or_default();
        let extra = ["/opt/homebrew/bin".to_string(), "/usr/local/bin".to_string(), home.join(".local/bin").to_string_lossy().to_string(), home.join("bin").to_string_lossy().to_string()];
        let current = std::env::var("PATH").unwrap_or_default();
        let mut seen = Vec::<String>::new();
        for p in from_shell.split(':').chain(current.split(':')).map(String::from).chain(extra) {
            if !p.is_empty() && !seen.contains(&p) {
                seen.push(p);
            }
        }
        seen.join(":")
    })
}

/// Start the editor on a note. `rel` is the note's path in the notes folder, `page_line` the line in its page (from 1).
/// { ok: true } once it has started, or { ok: false, error } when it could not start or failed at once (an
/// emacsclient with no Emacs server running exits with a message, for instance).
pub fn open(vault: &Path, rel: &str, page_line: i64, template: &str) -> Value {
    let file = margin_server::resolve(&vault.join(rel));
    if !file.starts_with(vault) || file == vault {
        return json!({ "ok": false, "error": "That note is not in the notes folder." });
    }
    let raw = match std::fs::read_to_string(&file) {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": format!("Could not read the note's file ({}).", e) }),
    };
    let line = (margin_server::core::front_matter_lines(&raw) as i64 + page_line.max(1)).max(1);
    let words = editor_args(template, &file.to_string_lossy(), line);
    let Some((cmd, args)) = words.split_first() else { return json!({ "ok": false, "error": "No external editor is set." }) };
    let mut child = match Command::new(cmd)
        .args(args)
        .env("PATH", search_path())
        .current_dir(file.parent().unwrap_or(vault))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return json!({ "ok": false, "error": format!("“{}” was not found.", cmd) }),
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    // An editor that keeps running (a GUI app started without -n) has started fine; let it go on its own.
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(2500) {
        if let Ok(Some(status)) = child.try_wait() {
            if status.success() {
                return json!({ "ok": true });
            }
            let mut err = String::new();
            if let Some(mut e) = child.stderr.take() {
                let _ = e.read_to_string(&mut err);
            }
            let last = err.trim().lines().last().unwrap_or("").to_string();
            let msg = if last.is_empty() { format!("“{}” stopped with code {}.", cmd, status.code().unwrap_or(-1)) } else { last };
            return json!({ "ok": false, "error": msg });
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(child.stderr.take());
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    json!({ "ok": true })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_like_the_electron_app() {
        assert_eq!(split_command(r#"code -g "{file}:{line}" a\ b 'c d'"#), vec!["code", "-g", "{file}:{line}", "a b", "c d"]);
        assert_eq!(editor_args("subl", "/n/a b.md", 3), vec!["subl", "/n/a b.md"]);
        assert_eq!(editor_args("", "/f.md", 7), vec!["neomacsclient", "-n", "+7", "/f.md"]);
    }
}
