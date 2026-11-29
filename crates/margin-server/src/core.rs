//! The notes folder: reading notes, writing them atomically, version history, the trash and the folder's settings.
//! Every note is a plain .md file with YAML front matter. There is no database.
use crate::util::*;
use crate::yaml;
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde_json::{json, Map, Value};

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const SNAPSHOT: &str = ".snapshot";
pub const DELETED: &str = ".deleted";
const BUCKET: i64 = 5 * 60 * 1000; // one version snapshot per 5-minute window
const MAX_VERSIONS: usize = 200;
const TYPES: [&str; 4] = ["note", "daily", "article", "scratch"];
pub const KNOWN: [&str; 11] = ["id", "title", "type", "tags", "pinned", "created", "updated", "expires", "source", "status", "view"];

#[derive(Debug)]
pub struct HttpError {
    pub status: u16,
    pub message: String,
    /// A complete answer to send instead of `{ error }` (the 409 of a refused save carries the note).
    pub body: Option<Value>,
}

impl HttpError {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        HttpError { status, message: message.into(), body: None }
    }
}

impl From<io::Error> for HttpError {
    fn from(e: io::Error) -> Self {
        HttpError::new(500, e.to_string())
    }
}

pub type Res<T> = Result<T, HttpError>;

#[derive(Clone, Debug)]
pub struct Rec {
    pub id: String,
    pub path: String,
    pub title: String,
    pub typ: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub created: String,
    pub updated: String,
    pub expires: Option<String>,
    pub source: Option<String>,
    pub status: Option<String>,
    pub view: Option<String>,
    pub content: String,
    pub extra: Map<String, Value>,
    pub version: Option<String>,
}

static FRONT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)\A---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\z)").unwrap());
static TAG_SPLIT: Lazy<Regex> = Lazy::new(|| Regex::new(r"[,\s]+").unwrap());

/// Split a file into its front matter (when it is a valid mapping) and its text, without the final newline.
pub fn parse_file(raw: &str) -> (Map<String, Value>, String) {
    let mut data = Map::new();
    let mut content = raw;
    if let Some(m) = FRONT.captures(raw) {
        if let Some(Value::Object(o)) = yaml::parse(m.get(1).unwrap().as_str()) {
            data = o;
            content = &raw[m.get(0).unwrap().end()..];
        }
    }
    let content = content.strip_suffix('\n').unwrap_or(content);
    (data, content.to_string())
}

/// Lines of front matter at the top of a file (so a line in the page is a line in the file).
pub fn front_matter_lines(raw: &str) -> usize {
    FRONT.find(raw).map(|m| m.as_str().split('\n').count() - 1).unwrap_or(0)
}

pub fn version_of(raw: &str) -> String {
    sha1_hex(raw.as_bytes())[..16].to_string()
}

pub struct FileTimes {
    pub created: SystemTime,
    pub modified: SystemTime,
}

impl FileTimes {
    pub fn of(meta: &fs::Metadata) -> Self {
        let modified = meta.modified().unwrap_or_else(|_| SystemTime::now());
        FileTimes { created: meta.created().unwrap_or(modified), modified }
    }
}

pub fn to_record(rel: &str, raw: &str, times: &FileTimes) -> Rec {
    let (data, content) = parse_file(raw);
    let mut extra = Map::new();
    for (k, v) in &data {
        if !KNOWN.contains(&k.as_str()) {
            extra.insert(k.clone(), v.clone());
        }
    }
    let tags: Vec<String> = match data.get("tags") {
        Some(Value::Array(a)) => a.iter().map(js_string).collect(),
        Some(Value::String(s)) => TAG_SPLIT.split(s).filter(|t| !t.is_empty()).map(String::from).collect(),
        _ => vec![],
    };
    let text = |k: &str| if truthy(data.get(k)) { Some(js_string(&data[k])) } else { None };
    Rec {
        id: text("id").unwrap_or_else(|| format!("p{}", &sha1_hex(rel.as_bytes())[..10])),
        path: rel.to_string(),
        title: text("title").unwrap_or_else(|| basename_without(rel, ".md").to_string()),
        typ: match data.get("type") {
            Some(Value::String(t)) if TYPES.contains(&t.as_str()) => t.clone(),
            _ => "note".into(),
        },
        tags: tags.into_iter().map(|t| t.strip_prefix('#').map(String::from).unwrap_or(t)).collect(),
        pinned: data.get("pinned") == Some(&Value::Bool(true)),
        created: iso(data.get("created")).unwrap_or_else(|| system_time_iso(times.created)),
        updated: iso(data.get("updated")).unwrap_or_else(|| system_time_iso(times.modified)),
        expires: iso(data.get("expires")),
        source: text("source"),
        status: text("status"),
        view: if data.get("view") == Some(&json!("canvas")) { Some("canvas".into()) } else { None },
        content,
        extra,
        version: Some(version_of(raw)),
    }
}

pub fn serialize(rec: &Rec) -> String {
    let mut data = Map::new();
    data.insert("id".into(), json!(rec.id));
    if sanitize_name(&rec.title) != basename_without(&rec.path, ".md") {
        data.insert("title".into(), json!(rec.title));
    }
    if rec.typ != "note" {
        data.insert("type".into(), json!(rec.typ));
    }
    if !rec.tags.is_empty() {
        data.insert("tags".into(), json!(rec.tags));
    }
    if rec.pinned {
        data.insert("pinned".into(), json!(true));
    }
    data.insert("created".into(), json!(rec.created));
    data.insert("updated".into(), json!(rec.updated));
    for (k, v) in [("expires", &rec.expires), ("source", &rec.source), ("status", &rec.status), ("view", &rec.view)] {
        if let Some(v) = v.as_ref().filter(|v| !v.is_empty()) {
            data.insert(k.into(), json!(v));
        }
    }
    for (k, v) in &rec.extra {
        data.insert(k.clone(), v.clone());
    }
    format!("---\n{}---\n{}\n", yaml::dump(&data), rec.content)
}

pub fn public_note(rec: &Rec) -> Value {
    let mut o = Map::new();
    o.insert("id".into(), json!(rec.id));
    o.insert("path".into(), json!(rec.path));
    o.insert("title".into(), json!(rec.title));
    o.insert("type".into(), json!(rec.typ));
    o.insert("tags".into(), json!(rec.tags));
    o.insert("pinned".into(), json!(rec.pinned));
    o.insert("created".into(), json!(rec.created));
    o.insert("updated".into(), json!(rec.updated));
    for (k, v) in [("expires", &rec.expires), ("source", &rec.source), ("status", &rec.status), ("view", &rec.view)] {
        if let Some(v) = v {
            o.insert(k.into(), json!(v));
        }
    }
    o.insert("content".into(), json!(rec.content));
    if let Some(v) = &rec.version {
        o.insert("version".into(), json!(v));
    }
    o.insert("properties".into(), Value::Object(rec.extra.clone()));
    let folder = dirname(&rec.path);
    o.insert("folder".into(), json!(if folder == "." { String::new() } else { folder }));
    Value::Object(o)
}

/// Properties as sent by the app: names that are not Margin's own fields, values that front matter can hold.
/// A value of null removes the property.
pub fn clean_properties(input: Option<&Value>) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(Value::Object(input)) = input else { return out };
    for (raw_key, value) in input {
        let key = raw_key.trim().replace([':', '\n', '\r'], " ");
        let key = slice16(&key, 60).trim().to_string();
        if key.is_empty() || KNOWN.contains(&key.as_str()) || value.is_null() {
            continue;
        }
        let v = match value {
            Value::Array(a) => Value::Array(a.iter().map(js_string).filter(|s| !s.trim().is_empty()).map(Value::String).collect()),
            other => other.clone(),
        };
        out.insert(key, v);
    }
    out
}

/// A note's path in the notes folder as given in settings: forward slashes, nothing outside the folder.
pub fn clean_note_path(p: Option<&Value>) -> String {
    let s = match p {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_string(v),
    };
    let s = s.replace('\\', "/");
    let parts: Vec<&str> = s.split('/').map(|x| x.trim()).filter(|x| !x.is_empty() && *x != ".").collect();
    if parts.contains(&"..") {
        String::new()
    } else {
        parts.join("/")
    }
}

/// The triage settings, from what the page sends merged into what there is: each key given replaces the old one,
/// cleaned; an empty value removes it. `rules` are { category | tag | title, note (a path), id? }, in order.
pub fn clean_triage(body: &Map<String, Value>, current: Option<&Value>) -> Value {
    let mut next = match current {
        Some(Value::Object(o)) => o.clone(),
        _ => Map::new(),
    };
    let text = |v: Option<&Value>| match v {
        Some(Value::String(s)) => s.trim().to_string(),
        _ => String::new(),
    };
    fn set(next: &mut Map<String, Value>, key: &str, value: Value) {
        let empty = match &value {
            Value::Null => true,
            Value::String(s) => s.is_empty(),
            Value::Array(a) => a.is_empty(),
            _ => false,
        };
        if empty {
            next.remove(key);
        } else {
            next.insert(key.into(), value);
        }
    }
    for k in ["note", "archive", "default", "workstreamNotebook"] {
        if body.contains_key(k) {
            set(&mut next, k, json!(clean_note_path(body.get(k))));
        }
    }
    if body.contains_key("heading") {
        let h = text(body.get("heading"));
        set(&mut next, "heading", json!(h.trim_start_matches('#').trim_start()));
    }
    if body.contains_key("position") {
        set(&mut next, "position", json!(if body.get("position") == Some(&json!("top")) { "top" } else { "" }));
    }
    if body.contains_key("addLine") {
        set(&mut next, "addLine", if body.get("addLine") == Some(&json!(true)) { json!(true) } else { json!("") });
    }
    if body.contains_key("strip") {
        let mut seen = Vec::<String>::new();
        if let Some(Value::Array(a)) = body.get("strip") {
            for v in a {
                let t = text(Some(v));
                if !t.is_empty() && !seen.contains(&t) {
                    seen.push(t);
                }
            }
        }
        set(&mut next, "strip", json!(seen));
    }
    if let Some(Value::Array(rules_in)) = body.get("rules") {
        let mut rules = Vec::new();
        for r in rules_in {
            let Value::Object(r) = r else { continue };
            let Some(kind) = ["category", "tag", "title"].into_iter().find(|k| !text(r.get(*k)).is_empty()) else { continue };
            let note = clean_note_path(r.get("note"));
            if note.is_empty() {
                continue;
            }
            let mut rule = Map::new();
            rule.insert(kind.into(), json!(text(r.get(kind))));
            rule.insert("note".into(), json!(note));
            let id = text(r.get("id"));
            if !id.is_empty() {
                rule.insert("id".into(), json!(id));
            }
            rules.push(Value::Object(rule));
        }
        set(&mut next, "rules", Value::Array(rules));
    }
    Value::Object(next)
}

/// Write a file atomically: to a hidden file beside it, then renamed over it, so nothing (a sync client, the program
/// that writes the triage note, a crash) ever sees it half-written.
pub fn write_atomic(file: &Path, data: &[u8]) -> io::Result<()> {
    let dir = file.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    let name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = dir.join(format!(".{}.{}.{}.tmp", name, std::process::id(), now_ms()));
    let result = fs::write(&tmp, data).and_then(|_| fs::rename(&tmp, file));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Move a file, also between disks: the notes folder can be on Google Drive and the trash on this computer, where
/// a plain rename fails. Copies, then removes the original only once the copy is in place.
pub fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    if let Some(dir) = to.parent() {
        fs::create_dir_all(dir)?;
    }
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices || e.raw_os_error() == Some(18) || e.kind() == io::ErrorKind::PermissionDenied || e.kind() == io::ErrorKind::Unsupported => {
            fs::copy(from, to)?;
            fs::remove_file(from)
        }
        Err(e) => Err(e),
    }
}

pub fn pretty_json(v: &Value, indent: &[u8]) -> String {
    use serde::Serialize;
    let mut buf = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(indent);
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
    v.serialize(&mut ser).unwrap();
    String::from_utf8(buf).unwrap()
}

pub struct Core {
    pub vault: PathBuf,
    pub vault_str: String,
    pub local: PathBuf,
    pub history: PathBuf,
    pub trash: PathBuf,
    pub config_file: PathBuf,
    /// Settings that belong to the notes folder itself rather than to one browser or app.
    pub config: Map<String, Value>,
    /// id -> note, in the order they were found.
    pub notes: indexmap_like::Notes,
    pub folders: Vec<String>,
}

/// An insertion-ordered map of notes (serde_json's ordered Map is not for structs, so a small one of our own).
pub mod indexmap_like {
    use super::Rec;
    use std::collections::HashMap;

    #[derive(Default)]
    pub struct Notes {
        order: Vec<String>,
        map: HashMap<String, Rec>,
    }

    impl Notes {
        pub fn get(&self, id: &str) -> Option<&Rec> {
            self.map.get(id)
        }
        pub fn get_mut(&mut self, id: &str) -> Option<&mut Rec> {
            self.map.get_mut(id)
        }
        pub fn contains(&self, id: &str) -> bool {
            self.map.contains_key(id)
        }
        pub fn insert(&mut self, rec: Rec) {
            if !self.map.contains_key(&rec.id) {
                self.order.push(rec.id.clone());
            }
            self.map.insert(rec.id.clone(), rec);
        }
        pub fn remove(&mut self, id: &str) -> Option<Rec> {
            let r = self.map.remove(id);
            if r.is_some() {
                self.order.retain(|x| x != id);
            }
            r
        }
        pub fn len(&self) -> usize {
            self.map.len()
        }
        pub fn is_empty(&self) -> bool {
            self.map.is_empty()
        }
        pub fn ids(&self) -> Vec<String> {
            self.order.clone()
        }
        pub fn values(&self) -> impl Iterator<Item = &Rec> {
            self.order.iter().filter_map(|id| self.map.get(id))
        }
    }
}

fn default_config() -> Map<String, Value> {
    let mut c = Map::new();
    c.insert("attachments".into(), json!("attachments"));
    c.insert("folderTags".into(), json!({}));
    c
}

impl Core {
    pub fn new(vault: PathBuf, data: &Path) -> Core {
        let vault_str = vault.to_string_lossy().to_string();
        let base = vault.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        static NOT_WORD: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^A-Za-z0-9_ .-]").unwrap());
        let mut base = NOT_WORD.replace_all(&base, "_").to_string();
        if base.is_empty() {
            base = "notes".into();
        }
        let local = data.join("Notes folders").join(format!("{} {}", base, &sha1_hex(vault_str.as_bytes())[..8]));
        let config_file = vault.join(".margin").join("config.json");
        let mut config = default_config();
        if let Ok(Value::Object(o)) = fs::read_to_string(&config_file).map_err(|_| ()).and_then(|t| serde_json::from_str(&t).map_err(|_| ())) {
            for (k, v) in o {
                config.insert(k, v);
            }
        }
        Core {
            history: local.join("history"),
            trash: local.join("trash"),
            local,
            vault,
            vault_str,
            config_file,
            config,
            notes: Default::default(),
            folders: vec![],
        }
    }

    pub fn attachments(&self) -> String {
        match self.config.get("attachments") {
            Some(Value::String(s)) if !s.is_empty() => s.clone(),
            _ => "attachments".into(),
        }
    }

    /// Folders that hold files, not notes: the configured one, plus the original default so older links keep working.
    fn is_attachments_dir(&self, name: &str) -> bool {
        let n = name.to_lowercase();
        n == self.attachments().to_lowercase() || n == "attachments"
    }

    /// A path in the notes folder, refused when it would lead outside it.
    pub fn abs(&self, rel: &str) -> Res<PathBuf> {
        let mut out = self.vault.clone();
        for part in rel.split(['/', '\\']) {
            match part {
                "" | "." => {}
                ".." => {
                    if !out.pop() || !out.starts_with(&self.vault) {
                        return Err(HttpError::new(400, "Invalid path"));
                    }
                }
                p => out.push(p),
            }
        }
        if !out.starts_with(&self.vault) {
            return Err(HttpError::new(400, "Invalid path"));
        }
        Ok(out)
    }

    /// The folder spelled as it already is on disk when one differs only in capitals.
    pub fn existing_folder(&self, folder: &str) -> String {
        let mut out = String::new();
        for part in folder.split('/').filter(|p| !p.is_empty()) {
            let want = if out.is_empty() { part.to_string() } else { format!("{}/{}", out, part) };
            out = self.folders.iter().find(|f| f.to_lowercase() == want.to_lowercase()).cloned().unwrap_or(want);
        }
        out
    }

    /// Read the notes folder's settings again: they can be edited by hand while Margin runs.
    pub fn reload_config(&mut self) {
        let Ok(text) = fs::read_to_string(&self.config_file) else { return };
        let Ok(Value::Object(next)) = serde_json::from_str::<Value>(&text) else { return };
        let mut c = default_config();
        for (k, v) in next {
            c.insert(k, v);
        }
        self.config = c;
    }

    pub fn write_config(&self) -> Res<()> {
        let text = pretty_json(&Value::Object(self.config.clone()), b"  ");
        if let Some(dir) = self.config_file.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(&self.config_file, text)?;
        Ok(())
    }

    /// Write a note atomically and record the version written.
    pub fn write_record(&self, rec: &mut Rec) -> Res<()> {
        let file = self.abs(&rec.path)?;
        let text = serialize(rec);
        write_atomic(&file, text.as_bytes())?;
        rec.version = Some(version_of(&text));
        Ok(())
    }

    /// Bring a note in memory up to date with its file, when something outside Margin has changed it since it was
    /// read or written. True when it had changed.
    pub fn sync_from_disk(&mut self, id: &str) -> bool {
        let Some(rec) = self.notes.get(id) else { return false };
        let Ok(file) = self.abs(&rec.path) else { return false };
        let (Ok(raw), Ok(meta)) = (fs::read_to_string(&file), fs::metadata(&file)) else { return false };
        if Some(version_of(&raw)) == rec.version {
            return false;
        }
        let mut fresh = to_record(&rec.path, &raw, &FileTimes::of(&meta));
        fresh.id = rec.id.clone();
        self.notes.insert(fresh);
        true
    }

    /// A free path for `title` inside `folder`; `current` is the note's own path (allowed).
    pub fn free_path(&self, folder: &str, title: &str, current: Option<&str>) -> Res<String> {
        let base = sanitize_name(title);
        let mut i = 1;
        loop {
            let name = if i == 1 { format!("{}.md", base) } else { format!("{} {}.md", base, i) };
            let rel = join(folder, &name);
            if current.is_some_and(|c| rel.to_lowercase() == c.to_lowercase()) {
                return Ok(rel);
            }
            if !self.abs(&rel)?.exists() {
                return Ok(rel);
            }
            i += 1;
        }
    }

    pub fn public_notes(&self) -> Vec<Value> {
        self.notes.values().map(public_note).collect()
    }

    // ---------- vault scanning ----------

    pub fn scan(&mut self) -> Res<()> {
        fs::create_dir_all(&self.vault)?;
        let mut files: Vec<(String, PathBuf)> = Vec::new();
        let mut dirs: Vec<String> = Vec::new();
        self.walk(&self.vault.clone(), "", &mut files, &mut dirs)?;
        // Reading is the slow part on a big folder: done in parallel, then put back in the order found.
        let read: Vec<Option<Rec>> = files
            .par_iter()
            .map(|(rel, full)| {
                let raw = fs::read(full).ok()?;
                let raw = String::from_utf8_lossy(&raw).to_string();
                let meta = fs::metadata(full).ok()?;
                Some(to_record(rel, &raw, &FileTimes::of(&meta)))
            })
            .collect();
        let mut next = indexmap_like::Notes::default();
        for mut rec in read.into_iter().flatten() {
            if next.contains(&rec.id) {
                rec.id = format!("p{}", &sha1_hex(rec.path.as_bytes())[..10]); // duplicated file: keep ids unique
            }
            next.insert(rec);
        }
        self.notes = next;
        dirs.sort_by(|a, b| locale_cmp(a, b));
        self.folders = dirs;
        self.purge_expired();
        Ok(())
    }

    fn walk(&self, dir: &Path, rel: &str, files: &mut Vec<(String, PathBuf)>, dirs: &mut Vec<String>) -> Res<()> {
        let mut entries: Vec<fs::DirEntry> = fs::read_dir(dir)?.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let r = if rel.is_empty() { name.clone() } else { format!("{}/{}", rel, name) };
            let full = e.path();
            let Ok(ft) = e.file_type() else { continue };
            // A link to a folder or file is followed, as Node's readdir with withFileTypes did not; only real ones count.
            if ft.is_dir() {
                if rel.is_empty() && self.is_attachments_dir(&name) {
                    continue;
                }
                dirs.push(r.clone());
                self.walk(&full, &r, files, dirs)?;
            } else if ft.is_file() && name.to_lowercase().ends_with(".md") {
                files.push((r, full));
            }
        }
        Ok(())
    }

    // ---------- trash ----------
    // Each deleted note is a file `<time>-<name>.md.deleted` in the trash. Where it came from (its path in the notes
    // folder) is kept in index.json there, so Restore can put it back in its notebook.

    fn trash_index_file(&self) -> PathBuf {
        self.trash.join("index.json")
    }

    fn read_trash_index(&self) -> Map<String, Value> {
        match fs::read_to_string(self.trash_index_file()).ok().and_then(|t| serde_json::from_str(&t).ok()) {
            Some(Value::Object(o)) => o,
            _ => Map::new(),
        }
    }

    fn write_trash_index(&self, index: &Map<String, Value>) -> Res<()> {
        fs::create_dir_all(&self.trash)?;
        fs::write(self.trash_index_file(), pretty_json(&Value::Object(index.clone()), b" "))?;
        Ok(())
    }

    /// Move a note to the trash. Fails if it cannot be moved, so nothing goes on as if it had been.
    pub fn trash_file(&mut self, id: &str) -> Res<String> {
        let rec = self.notes.get(id).cloned().ok_or_else(|| HttpError::new(404, "Note not found"))?;
        let name = format!("{}-{}{}", now_ms(), basename(&rec.path), DELETED);
        move_file(&self.abs(&rec.path)?, &self.trash.join(&name))?;
        let mut index = self.read_trash_index();
        index.insert(name.clone(), json!({ "path": rec.path, "title": rec.title }));
        self.write_trash_index(&index)?;
        self.notes.remove(id);
        Ok(name)
    }

    /// A trashed file by its name, checked to be one of the trash's own files.
    fn trash_path(&self, name: &str) -> Res<PathBuf> {
        let file = basename(name);
        if !file.ends_with(DELETED) {
            return Err(HttpError::new(400, "Not a deleted note"));
        }
        Ok(self.trash.join(file))
    }

    pub fn read_trashed(&self, name: &str) -> Res<String> {
        let raw = fs::read_to_string(self.trash_path(name)?).map_err(|_| HttpError::new(404, "That note is no longer in the trash"))?;
        Ok(parse_file(&raw).1)
    }

    /// What the trash holds, newest first: title, notebook it came from (null when not known), when, a line of text.
    pub fn list_trash(&self) -> Vec<Value> {
        static NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d+)-(.*?)(\.md)?\.deleted$").unwrap());
        static HEADINGS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^#+\s+").unwrap());
        static MARKS: Lazy<Regex> = Lazy::new(|| Regex::new(r"[*_`>#\[\]]").unwrap());
        let index = self.read_trash_index();
        let mut out: Vec<(i64, Value)> = Vec::new();
        let Ok(entries) = fs::read_dir(&self.trash) else { return vec![] };
        let mut names: Vec<String> = entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        names.sort();
        for file in names {
            if !file.ends_with(DELETED) {
                continue;
            }
            let Ok(raw) = fs::read_to_string(self.trash.join(&file)) else { continue };
            let (data, content) = parse_file(&raw);
            let m = NAME.captures(&file);
            let entry = index.get(&file);
            let from = entry.and_then(|e| e.get("path")).and_then(|p| p.as_str()).filter(|p| !p.is_empty());
            let folder = from.map(dirname);
            let text = HEADINGS.replace_all(&content, "");
            let text = MARKS.replace_all(&text, "");
            let text = SPACES_RE.replace_all(&text, " ");
            let deleted: i64 = m.as_ref().and_then(|m| m[1].parse().ok()).unwrap_or(0);
            let title = entry
                .and_then(|e| e.get("title"))
                .filter(|t| truthy(Some(t)))
                .map(js_string)
                .or_else(|| if truthy(data.get("title")) { Some(js_string(&data["title"])) } else { None })
                .unwrap_or_else(|| m.as_ref().map(|m| m[2].to_string()).unwrap_or_else(|| file.clone()));
            out.push((
                deleted,
                json!({
                    "file": file,
                    "title": title,
                    "folder": match folder { None => Value::Null, Some(f) if f == "." => json!(""), Some(f) => json!(f) },
                    "deleted": deleted,
                    "snippet": slice16(text.trim(), 160),
                }),
            ));
        }
        out.sort_by(|a, b| b.0.cmp(&a.0));
        out.into_iter().map(|x| x.1).collect()
    }

    /// Put a deleted note back where it was (a note with its name there already: " (restored)" is added).
    pub fn restore_trash(&mut self, name: &str) -> Res<Option<Value>> {
        let file = self.trash_path(name)?;
        if !file.exists() {
            return Err(HttpError::new(404, "That note is no longer in the trash"));
        }
        let fname = basename(&file.to_string_lossy()).to_string();
        let mut index = self.read_trash_index();
        let was = index.get(&fname).and_then(|e| e.get("path")).and_then(|p| p.as_str()).filter(|p| !p.is_empty()).map(String::from);
        static STAMP: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d+-").unwrap());
        static TAIL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\.md)?\.deleted$").unwrap());
        let base = TAIL.replace(&STAMP.replace(&fname, ""), "").to_string();
        let folder = match &was {
            Some(w) => {
                let d = dirname(w);
                self.existing_folder(&sanitize_folder(if d == "." { "" } else { &d }))
            }
            None => String::new(),
        };
        let mut rel = join(&folder, &format!("{}.md", sanitize_name(&base)));
        if self.abs(&rel)?.exists() {
            rel = self.free_path(&folder, &format!("{} (restored)", sanitize_name(&base)), None)?;
        }
        move_file(&file, &self.abs(&rel)?)?;
        index.remove(&fname);
        self.write_trash_index(&index)?;
        self.scan()?;
        Ok(self.notes.values().find(|r| r.path == rel).map(public_note))
    }

    pub fn remove_trash(&self, names: &[String]) -> Res<()> {
        let mut index = self.read_trash_index();
        for name in names {
            let p = self.trash_path(name)?;
            let _ = fs::remove_file(p);
            index.remove(basename(name));
        }
        self.write_trash_index(&index)
    }

    pub fn purge_expired(&mut self) {
        let now = chrono::Utc::now();
        let expired: Vec<String> = self
            .notes
            .values()
            .filter(|r| r.typ == "scratch" && r.expires.as_deref().and_then(parse_date).is_some_and(|e| e < now))
            .map(|r| r.id.clone())
            .collect();
        for id in expired {
            // Left for the next look if it cannot be moved now; reading the notes must not fail over it.
            if let Err(e) = self.trash_file(&id) {
                eprintln!("Could not move an expired scratch note to the trash: {}", e.message);
            }
        }
    }

    // ---------- version history ----------

    pub fn list_versions(&self, id: &str) -> Vec<i64> {
        let dir = self.history.join(basename(id));
        let mut v: Vec<i64> = fs::read_dir(dir)
            .map(|it| {
                it.filter_map(|e| e.ok())
                    .filter_map(|e| e.file_name().to_string_lossy().strip_suffix(SNAPSHOT).and_then(|n| n.parse().ok()))
                    .collect()
            })
            .unwrap_or_default();
        v.sort_by(|a, b| b.cmp(a));
        v
    }

    pub fn read_version(&self, id: &str, ts: i64) -> Res<String> {
        fs::read_to_string(self.history.join(basename(id)).join(format!("{}{}", ts, SNAPSHOT))).map_err(|_| HttpError::new(404, "Version not found"))
    }

    pub fn snapshot(&self, id: &str, previous: &str, content: &str) -> Res<()> {
        let dir = self.history.join(id);
        fs::create_dir_all(&dir)?;
        let versions = self.list_versions(id);
        let bucket = now_ms() / BUCKET * BUCKET;
        // Keep the state from before the first tracked edit so there is always something to go back to.
        if versions.is_empty() && !previous.trim().is_empty() {
            fs::write(dir.join(format!("{}{}", bucket - BUCKET, SNAPSHOT)), previous)?;
        }
        fs::write(dir.join(format!("{}{}", bucket, SNAPSHOT)), content)?;
        for old in versions.iter().skip(MAX_VERSIONS) {
            let _ = fs::remove_file(dir.join(format!("{}{}", old, SNAPSHOT)));
        }
        Ok(())
    }

    /// Before 1.26, snapshots and deleted notes were kept in .history and .trash inside the notes folder. Move them
    /// here, once, at start-up, file by file, then remove the old folders. A file already here with the same name wins.
    pub fn move_old_folders(&self) {
        fn walk(from: &Path, to: &Path, moved: &mut usize) {
            let Ok(entries) = fs::read_dir(from) else { return };
            for e in entries.filter_map(|e| e.ok()) {
                let a = e.path();
                let b = to.join(e.file_name());
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_dir() {
                    walk(&a, &b, moved);
                } else if ft.is_file() {
                    let _ = fs::create_dir_all(to);
                    if !b.exists() {
                        let _ = fs::copy(&a, &b);
                    }
                    *moved += 1;
                }
            }
        }
        let mut moved = 0;
        for (from, to) in [(self.vault.join(".history"), &self.history), (self.vault.join(".trash"), &self.trash)] {
            if !from.exists() {
                continue;
            }
            walk(&from, to, &mut moved);
            let _ = fs::remove_dir_all(&from);
        }
        if moved > 0 {
            println!("Moved {} version and trash files out of the notes folder, to {}", moved, self.local.display());
        }
    }

    /// Before 1.25, snapshots and deleted notes were saved as .md. Rename any left from then, once, at start-up.
    pub fn rename_old_copies(&self) {
        static OLD: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d+\.md$").unwrap());
        let mut renamed = 0;
        if let Ok(ids) = fs::read_dir(&self.history) {
            for id in ids.filter_map(|e| e.ok()) {
                let dir = id.path();
                let Ok(files) = fs::read_dir(&dir) else { continue };
                for f in files.filter_map(|e| e.ok()) {
                    let name = f.file_name().to_string_lossy().to_string();
                    if !OLD.is_match(&name) {
                        continue;
                    }
                    let to = dir.join(format!("{}{}", &name[..name.len() - 3], SNAPSHOT));
                    if to.exists() {
                        let _ = fs::remove_file(f.path());
                    } else {
                        let _ = fs::rename(f.path(), to);
                    }
                    renamed += 1;
                }
            }
        }
        if let Ok(files) = fs::read_dir(&self.trash) {
            for f in files.filter_map(|e| e.ok()) {
                let name = f.file_name().to_string_lossy().to_string();
                if !name.to_lowercase().ends_with(".md") {
                    continue;
                }
                let _ = fs::rename(f.path(), self.trash.join(format!("{}{}", name, DELETED)));
                renamed += 1;
            }
        }
        if renamed > 0 {
            println!("Renamed {} version and trash files so they are not listed as documents.", renamed);
        }
    }

    // ---------- notes ----------

    pub fn create_note(&mut self, b: &Map<String, Value>) -> Res<Value> {
        let folder = self.existing_folder(&sanitize_folder(&b.get("folder").map(js_string_or_empty).unwrap_or_default()));
        let title = if truthy(b.get("title")) { js_string(&b["title"]) } else { "Untitled".into() };
        let title = if title.trim().is_empty() { "Untitled".to_string() } else { title.trim().to_string() };
        let now = now_iso();
        let id = match b.get("id") {
            Some(v) if truthy(Some(v)) && !self.notes.contains(&js_string(v)) => js_string(v),
            _ => new_id(),
        };
        let path = self.free_path(&folder, &title, None)?;
        let text = |k: &str| if truthy(b.get(k)) { Some(js_string(&b[k])) } else { None };
        let mut rec = Rec {
            id,
            title: if sanitize_name(&title) == title { basename_without(&path, ".md").to_string() } else { title.clone() },
            path,
            typ: match b.get("type") {
                Some(Value::String(t)) if TYPES.contains(&t.as_str()) => t.clone(),
                _ => "note".into(),
            },
            tags: match b.get("tags") {
                Some(Value::Array(a)) => a.iter().map(js_string).collect(),
                _ => vec![],
            },
            pinned: b.get("pinned") == Some(&json!(true)),
            created: iso(b.get("created")).unwrap_or_else(|| now.clone()),
            updated: now,
            expires: iso(b.get("expires")),
            source: text("source"),
            status: text("status"),
            view: if b.get("view") == Some(&json!("canvas")) { Some("canvas".into()) } else { None },
            content: match b.get("content") {
                None | Some(Value::Null) => String::new(),
                Some(v) => js_string(v),
            },
            extra: Map::new(),
            version: None,
        };
        self.write_record(&mut rec)?;
        let note = public_note(&rec);
        self.notes.insert(rec);
        let top: Vec<&str> = folder.split('/').filter(|s| !s.is_empty()).collect();
        for i in 1..=top.len() {
            let f = top[..i].join("/");
            if !self.folders.contains(&f) {
                self.folders.push(f);
            }
        }
        self.folders.sort_by(|a, b| locale_cmp(a, b));
        Ok(json!({ "note": note, "folders": self.folders }))
    }

    pub fn update_note(&mut self, id: &str, b: &Map<String, Value>) -> Res<Value> {
        if !self.notes.contains(id) {
            return Err(HttpError::new(404, "Note not found"));
        }
        // A save says which version of the note it was made from (`base`). If the file has changed on disk since,
        // the save is refused and the note as it is now is sent back, so a newer version is never overwritten.
        self.sync_from_disk(id);
        let mut rec = self.notes.get(id).cloned().unwrap();
        if let (Some(Value::String(_)), Some(Value::String(base))) = (b.get("content"), b.get("base")) {
            if !base.is_empty() && Some(base) != rec.version.as_ref() {
                return Err(HttpError {
                    status: 409,
                    message: String::new(),
                    body: Some(json!({ "error": format!("“{}” was changed outside Margin.", rec.title), "note": public_note(&rec) })),
                });
            }
        }
        let mut touched = Vec::new();
        let previous = rec.content.clone();
        let old_title = rec.title.clone();
        let old_path = rec.path.clone();

        if let Some(Value::String(c)) = b.get("content") {
            rec.content = c.clone();
        }
        if let Some(Value::Array(tags)) = b.get("tags") {
            let mut out: Vec<String> = Vec::new();
            for t in tags {
                let t = js_string(t);
                let t = t.strip_prefix('#').unwrap_or(&t).trim().to_string();
                if !t.is_empty() && !out.contains(&t) {
                    out.push(t);
                }
            }
            rec.tags = out;
        }
        if let Some(Value::Bool(p)) = b.get("pinned") {
            rec.pinned = *p;
        }
        if let Some(Value::String(t)) = b.get("type") {
            if TYPES.contains(&t.as_str()) {
                rec.typ = t.clone();
            }
        }
        if b.contains_key("source") {
            rec.source = if truthy(b.get("source")) { Some(js_string(&b["source"])) } else { None };
        }
        if b.contains_key("status") {
            rec.status = if truthy(b.get("status")) { Some(js_string(&b["status"])) } else { None };
        }
        if b.contains_key("expires") {
            rec.expires = iso(b.get("expires"));
        }
        if b.contains_key("view") {
            rec.view = if b.get("view") == Some(&json!("canvas")) { Some("canvas".into()) } else { None };
        }
        if let Some(Value::String(t)) = b.get("title") {
            if !t.trim().is_empty() {
                rec.title = t.trim().to_string();
            }
        }
        let mut props_changed = false;
        if b.contains_key("properties") {
            let clean = clean_properties(b.get("properties"));
            if Value::Object(clean.clone()).to_string() != Value::Object(rec.extra.clone()).to_string() {
                props_changed = true;
                rec.extra = clean;
            }
        }

        let cur = dirname(&rec.path);
        let cur_folder = if cur == "." { String::new() } else { cur };
        let folder = match b.get("folder") {
            Some(Value::String(f)) => self.existing_folder(&sanitize_folder(f)),
            _ => cur_folder.clone(),
        };
        if rec.title != old_title || folder != cur_folder {
            let target = self.free_path(&folder, &rec.title, Some(&old_path))?;
            if target != old_path {
                let to = self.abs(&target)?;
                if let Some(d) = to.parent() {
                    fs::create_dir_all(d)?;
                }
                fs::rename(self.abs(&old_path)?, &to)?;
                rec.path = target.clone();
                if sanitize_name(&rec.title) == rec.title {
                    rec.title = basename_without(&target, ".md").to_string();
                }
            }
        }

        let content_changed = rec.content != previous;
        if content_changed || rec.title != old_title || props_changed {
            rec.updated = now_iso();
        }
        self.write_record(&mut rec)?;
        if content_changed {
            self.snapshot(&rec.id, &previous, &rec.content)?;
        }
        let new_title = rec.title.clone();
        let note = public_note(&rec);
        self.notes.insert(rec);

        // Keep [[wikilinks]] pointing at this note when it is renamed.
        if new_title != old_title {
            let re = Regex::new(&format!(r"(?i)\[\[{}(\]\]|\||#)", regex::escape(&old_title))).unwrap();
            for other in self.notes.ids() {
                if other == id {
                    continue;
                }
                self.sync_from_disk(&other);
                let mut o = self.notes.get(&other).cloned().unwrap();
                let replaced = re.replace_all(&o.content, |c: &regex::Captures| format!("[[{}{}", new_title, &c[1])).to_string();
                if replaced != o.content {
                    o.content = replaced;
                    self.write_record(&mut o)?;
                    touched.push(public_note(&o));
                    self.notes.insert(o);
                }
            }
        }
        Ok(json!({ "note": note, "touched": touched }))
    }

    pub fn fresh(&mut self, id: &str) -> Res<Value> {
        if !self.notes.contains(id) {
            return Err(HttpError::new(404, "Note not found"));
        }
        self.sync_from_disk(id);
        Ok(json!({ "note": public_note(self.notes.get(id).unwrap()) }))
    }

    /// The notes on screen, checked against their files: the ones changed on disk since the page got them.
    pub fn changed_since(&mut self, want: &Map<String, Value>) -> Value {
        let mut changed = Vec::new();
        for (id, version) in want {
            if !self.notes.contains(id) {
                continue;
            }
            self.sync_from_disk(id);
            let rec = self.notes.get(id).unwrap();
            if rec.version.as_ref().map(|v| json!(v)) != Some(version.clone()) {
                changed.push(public_note(rec));
            }
        }
        json!({ "changed": changed })
    }

    // ---------- folders ----------

    pub fn create_folder(&mut self, path: Option<&Value>) -> Res<Value> {
        let folder = self.existing_folder(&sanitize_folder(&path.map(js_string_or_empty).unwrap_or_default()));
        if folder.is_empty() {
            return Err(HttpError::new(400, "Folder name required"));
        }
        fs::create_dir_all(self.abs(&folder)?)?;
        self.scan()?;
        Ok(json!({ "folders": self.folders, "path": folder }))
    }

    pub fn rename_folder(&mut self, from: Option<&Value>, to: Option<&Value>) -> Res<Value> {
        let from = sanitize_folder(&from.map(js_string_or_empty).unwrap_or_default());
        let to = sanitize_folder(&to.map(js_string_or_empty).unwrap_or_default());
        if from.is_empty() || to.is_empty() {
            return Err(HttpError::new(400, "Folder name required"));
        }
        if !self.abs(&from)?.exists() {
            return Err(HttpError::new(404, "Folder not found"));
        }
        if self.abs(&to)?.exists() {
            return Err(HttpError::new(409, "A folder with that name already exists"));
        }
        if let Some(d) = self.abs(&to)?.parent() {
            fs::create_dir_all(d)?;
        }
        fs::rename(self.abs(&from)?, self.abs(&to)?)?;
        // Files without a stored id are identified by path, so pin their ids before the move is visible.
        for id in self.notes.ids() {
            let mut rec = self.notes.get(&id).cloned().unwrap();
            if rec.path == from || rec.path.starts_with(&format!("{}/", from)) {
                rec.path = format!("{}{}", to, &rec.path[from.len()..]);
                self.write_record(&mut rec)?;
                self.notes.insert(rec);
            }
        }
        self.scan()?;
        Ok(json!({ "notes": self.public_notes(), "folders": self.folders }))
    }

    pub fn delete_folder(&mut self, path: Option<&Value>) -> Res<Value> {
        let folder = sanitize_folder(&path.map(js_string_or_empty).unwrap_or_default());
        if folder.is_empty() {
            return Err(HttpError::new(400, "Folder name required"));
        }
        let prefix = format!("{}/", folder);
        let inside: Vec<String> = self.notes.values().filter(|r| r.path.starts_with(&prefix)).map(|r| r.id.clone()).collect();
        for id in inside {
            self.trash_file(&id)?;
        }
        let _ = fs::remove_dir_all(self.abs(&folder)?);
        self.scan()?;
        Ok(json!({ "notes": self.public_notes(), "folders": self.folders }))
    }

    // ---------- settings ----------

    /// Whether this notes folder lets notes load pictures and embeds from the web.
    pub fn remote_content(&self) -> bool {
        self.config.get("remoteContent") == Some(&Value::Bool(true))
    }

    pub fn put_config(&mut self, b: &Map<String, Value>) -> Res<Value> {
        let attachments = matches!(b.get("attachments"), Some(Value::String(_)));
        if let Some(Value::String(a)) = b.get("attachments") {
            let name = sanitize_name(a);
            let prefix = format!("{}/", name.to_lowercase());
            if self.notes.values().any(|n| n.path.to_lowercase().starts_with(&prefix)) {
                return Err(HttpError::new(409, format!("“{}” is a notebook with notes in it. Pick a folder that only holds files.", name)));
            }
            self.config.insert("attachments".into(), json!(name));
        }
        // Tags that notes take on when they are created in, or moved into, a notebook: { "Meetings": ["meeting"] }.
        if let Some(Value::Object(ft)) = b.get("folderTags") {
            let mut next = Map::new();
            for (folder, tags) in ft {
                let mut clean: Vec<String> = Vec::new();
                if let Value::Array(a) = tags {
                    for t in a {
                        let t = js_string(t);
                        let t = t.trim();
                        let t = t.strip_prefix('#').unwrap_or(t).to_string();
                        if !t.is_empty() && !clean.contains(&t) {
                            clean.push(t);
                        }
                    }
                }
                let f = sanitize_folder(folder);
                if !f.is_empty() && !clean.is_empty() {
                    next.insert(f, json!(clean));
                }
            }
            self.config.insert("folderTags".into(), Value::Object(next));
        }
        // Whether notes may show pictures and embeds from the web (off unless set; see content_policy in lib.rs).
        if let Some(Value::Bool(on)) = b.get("remoteContent") {
            self.config.insert("remoteContent".into(), json!(on));
        }
        // The triage note (written by an outside program) and how its tasks are moved: kept as given, merged.
        if let Some(Value::Object(t)) = b.get("triage") {
            let cleaned = clean_triage(t, self.config.get("triage"));
            self.config.insert("triage".into(), cleaned);
        }
        self.write_config()?;
        if attachments {
            self.scan()?;
        }
        Ok(json!({ "config": self.config, "folders": self.folders }))
    }

    /// The starter notes, written into an empty notes folder on first run.
    pub fn seed(&mut self) -> Res<()> {
        let today = chrono::Local::now().date_naive();
        let yesterday = today - chrono::Duration::days(1);
        let fill = |s: &str| s.replace("{{today}}", &today.format("%Y-%m-%d").to_string()).replace("{{yesterday}}", &yesterday.format("%Y-%m-%d").to_string());
        let seed: Vec<Map<String, Value>> = serde_json::from_str(include_str!("../seed.json")).unwrap();
        let now = now_ms();
        for n in seed {
            let text = |k: &str| n.get(k).and_then(|v| v.as_str()).map(fill);
            let mut rec = Rec {
                id: new_id(),
                path: text("path").unwrap_or_default(),
                title: text("title").unwrap_or_default(),
                typ: text("type").unwrap_or_else(|| "note".into()),
                tags: n.get("tags").and_then(|t| t.as_array()).map(|a| a.iter().map(js_string).collect()).unwrap_or_default(),
                pinned: n.get("pinned") == Some(&json!(true)),
                created: ms_iso(now - n.get("createdAgo").and_then(|v| v.as_i64()).unwrap_or(0)),
                updated: ms_iso(now - n.get("updatedAgo").and_then(|v| v.as_i64()).unwrap_or(0)),
                expires: n.get("expiresIn").and_then(|v| v.as_i64()).map(|ms| ms_iso(now + ms)),
                source: text("source"),
                status: text("status"),
                view: text("view"),
                content: text("content").unwrap_or_default(),
                extra: Map::new(),
                version: None,
            };
            self.write_record(&mut rec)?;
        }
        self.scan()?;
        println!("Created a starter vault with {} notes.", self.notes.len());
        Ok(())
    }
}

static SPACES_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

/// `String(x ?? '')`.
pub fn js_string_or_empty(v: &Value) -> String {
    if v.is_null() {
        String::new()
    } else {
        js_string(v)
    }
}

