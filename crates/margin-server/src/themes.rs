//! Colour themes in Bear's theme format. Themes are kept in the notes folder (.margin/themes/<name>.theme), so every
//! computer that opens the folder has them, Bear or not. They come from the Bear app installed on this computer (read
//! only, never changed) or from a .theme file. Margin ships no Bear themes: its own examples (themes/ in the project,
//! built into this program) name a Bear theme as their "base theme" and list only what they change.
use crate::core::{pretty_json, HttpError, Res};
use crate::util::locale_cmp;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(rust_embed::RustEmbed)]
#[folder = "../../themes"]
#[include = "*.theme"]
struct Examples;

/// Where Bear keeps its themes on this computer, if it is installed. MARGIN_BEAR_THEMES points elsewhere for tests.
pub fn bear_theme_dir() -> Option<PathBuf> {
    if let Ok(v) = std::env::var("MARGIN_BEAR_THEMES") {
        return if v.is_empty() { None } else { Some(PathBuf::from(v)) };
    }
    if !cfg!(target_os = "macos") {
        return None;
    }
    let inside = "Contents/Frameworks/BearCore.framework/Versions/A/Resources";
    let home = dirs::home_dir().unwrap_or_default();
    for app in [PathBuf::from("/Applications/Bear.app"), home.join("Applications").join("Bear.app")] {
        let dir = app.join(inside);
        if dir.exists() {
            return Some(dir);
        }
    }
    None
}

/// A theme's name as a file name: no path parts, nothing a file system refuses.
pub fn clean_name(name: &str) -> String {
    let n = name.strip_suffix(".theme").or_else(|| if name.to_lowercase().ends_with(".theme") { Some(&name[..name.len() - 6]) } else { None }).unwrap_or(name);
    let n: String = n.chars().map(|c| if "\\/:*?\"<>|".contains(c) || (c as u32) < 0x20 { ' ' } else { c }).collect();
    let n = n.split_whitespace().collect::<Vec<_>>().join(" ");
    let n = crate::util::slice16(&n, 80);
    if n.is_empty() || n.starts_with('.') {
        String::new()
    } else {
        n
    }
}

/// b over a: objects merged key by key, anything else from b.
fn deep_merge(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            let mut out = x.clone();
            for (k, v) in y {
                let merged = deep_merge(x.get(k).unwrap_or(&Value::Null), v);
                out.insert(k.clone(), merged);
            }
            Value::Object(out)
        }
        _ => b.clone(),
    }
}

fn base_of(t: &Value) -> Option<String> {
    t.get("meta").and_then(|m| m.get("base theme")).and_then(|b| b.as_str()).map(String::from)
}

/// A theme with what it inherits filled in. Bases are looked up among `known`; a missing base leaves it as it is.
fn complete(theme: &Value, known: &HashMap<String, Value>, seen: &mut HashSet<String>) -> Value {
    let Some(base) = base_of(theme) else { return theme.clone() };
    if seen.contains(&base) || !known.contains_key(&base) {
        return theme.clone();
    }
    seen.insert(base.clone());
    let parent = complete(&known[&base], known, seen);
    let mut merged = deep_merge(&parent, theme);
    let mut meta = merged.get("meta").and_then(|m| m.as_object()).cloned().unwrap_or_default();
    meta.insert("base theme".into(), json!(base));
    merged.as_object_mut().unwrap().insert("meta".into(), Value::Object(meta));
    merged
}

fn complete_in(theme: &Value, known: &HashMap<String, Value>) -> Value {
    complete(theme, known, &mut HashSet::new())
}

fn parse_theme(text: &str) -> Option<Value> {
    serde_json::from_str::<Value>(text).ok().filter(|v| v.is_object())
}

/// The themes in a folder, by name, skipping files that are not JSON objects.
fn read_themes(dir: &Path) -> Vec<(String, Value)> {
    let Ok(entries) = fs::read_dir(dir) else { return vec![] };
    let mut files: Vec<String> = entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|f| f.to_lowercase().ends_with(".theme")).collect();
    files.sort_by(|a, b| locale_cmp(a, b));
    files
        .into_iter()
        .filter_map(|f| {
            let theme = parse_theme(&fs::read_to_string(dir.join(&f)).ok()?)?;
            Some((f[..f.len() - 6].to_string(), theme))
        })
        .collect()
}

fn listed(themes: &[(String, Value)]) -> Value {
    Value::Array(themes.iter().map(|(n, t)| json!({ "name": n, "theme": t })).collect())
}

fn has_page(t: &Value) -> bool {
    ["editor", "base"].iter().any(|s| t.get(*s).and_then(|x| x.get("background color")).is_some_and(|c| c.is_string()))
}

pub struct Themes {
    dir: PathBuf,
}

struct Example {
    name: String,
    theme: Value,
    base: String,
    ready: bool,
}

impl Themes {
    pub fn new(vault: &Path) -> Themes {
        Themes { dir: vault.join(".margin").join("themes") }
    }

    /// The themes a theme can be built on: Bear's on this computer, then the notes folder's (which win).
    fn known(&self) -> HashMap<String, Value> {
        let mut m = HashMap::new();
        if let Some(from) = bear_theme_dir() {
            m.extend(read_themes(&from));
        }
        m.extend(read_themes(&self.dir));
        m
    }

    fn examples(&self) -> Vec<Example> {
        let known = self.known();
        let mut names: Vec<String> = Examples::iter().map(|f| f.to_string()).collect();
        names.sort_by(|a, b| locale_cmp(a, b));
        names
            .into_iter()
            .filter_map(|f| {
                let data = Examples::get(&f)?;
                let theme = parse_theme(std::str::from_utf8(&data.data).ok()?)?;
                let full = complete_in(&theme, &known);
                let base = base_of(&theme).unwrap_or_default();
                let ready = has_page(&full) && (base.is_empty() || known.contains_key(&base));
                Some(Example { name: f[..f.len() - 6].to_string(), theme: full, base, ready })
            })
            .collect()
    }

    pub fn get_examples(&self) -> Value {
        json!({ "themes": self.examples().into_iter().map(|e| json!({ "name": e.name, "theme": e.theme, "base": e.base, "ready": e.ready })).collect::<Vec<_>>() })
    }

    pub fn list(&self) -> Value {
        json!({ "themes": listed(&read_themes(&self.dir)), "bear": bear_theme_dir().is_some() })
    }

    pub fn bear(&self) -> Res<Value> {
        let from = bear_theme_dir().ok_or_else(|| HttpError::new(404, "Bear is not installed on this computer"))?;
        let themes = read_themes(&from);
        let known: HashMap<String, Value> = themes.iter().cloned().collect();
        Ok(json!({ "themes": themes.iter().map(|(n, t)| json!({ "name": n, "theme": complete_in(t, &known) })).collect::<Vec<_>>() }))
    }

    /// Add themes to the notes folder: { examples }, { names } from Bear, or { name, theme } from a file. A theme with
    /// the same name is replaced. Each is written to a hidden file and renamed into place.
    pub fn add(&self, b: &Map<String, Value>) -> Res<Value> {
        let not_here = |base: &str| format!("It builds on the theme “{}”, which is not here: add that one first, or add it on a computer with Bear", base);
        let mut add: Vec<(String, Value)> = Vec::new();
        if let Some(Value::Array(names)) = b.get("examples") {
            let all = self.examples();
            for n in names {
                let n = crate::util::js_string(n);
                let t = all.iter().find(|e| e.name == n).ok_or_else(|| HttpError::new(404, format!("Margin has no example theme called “{}”", n)))?;
                if !t.ready {
                    return Err(HttpError::new(400, not_here(&t.base)));
                }
                add.push((clean_name(&n), t.theme.clone()));
            }
        } else if let Some(Value::Array(names)) = b.get("names") {
            let from = bear_theme_dir().ok_or_else(|| HttpError::new(404, "Bear is not installed on this computer"))?;
            let bear: HashMap<String, Value> = read_themes(&from).into_iter().collect();
            for n in names {
                let n = crate::util::js_string(n);
                let t = bear.get(&n).ok_or_else(|| HttpError::new(404, format!("Bear has no theme called “{}”", n)))?;
                // Written complete, so it does not depend on Bear being on the computer that uses it.
                add.push((clean_name(&n), complete_in(t, &bear)));
            }
        } else {
            let theme = b.get("theme").filter(|t| t.is_object()).ok_or_else(|| HttpError::new(400, "That is not a theme file"))?;
            let full = complete_in(theme, &self.known());
            if !has_page(&full) {
                return Err(HttpError::new(400, match base_of(theme) { Some(base) => not_here(&base), None => "That is not a theme file".into() }));
            }
            let name = b.get("name").map(crate::core::js_string_or_empty).unwrap_or_default();
            add.push((clean_name(&name), full));
        }
        if add.iter().any(|(n, _)| n.is_empty()) {
            return Err(HttpError::new(400, "A theme needs a name"));
        }
        fs::create_dir_all(&self.dir)?;
        for (name, theme) in &add {
            let file = self.dir.join(format!("{}.theme", name));
            let tmp = self.dir.join(format!(".{}.{}.tmp", name, std::process::id()));
            fs::write(&tmp, pretty_json(theme, b"  "))?;
            fs::rename(&tmp, &file)?;
        }
        Ok(json!({ "themes": listed(&read_themes(&self.dir)), "added": add.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>() }))
    }

    pub fn remove(&self, name: &str) -> Res<Value> {
        let name = clean_name(name);
        if name.is_empty() {
            return Err(HttpError::new(400, "A theme needs a name"));
        }
        let _ = fs::remove_file(self.dir.join(format!("{}.theme", name)));
        Ok(json!({ "themes": listed(&read_themes(&self.dir)) }))
    }
}
