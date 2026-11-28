//! Import an Obsidian vault by copying it into the Margin vault. The Obsidian folder is only read, never changed.
//!
//! What gets converted on the way in:
//!   ![[image.png|300]]      → ![image|300](attachments/image.png), and the file is copied
//!   ![[Some note]]          → [[Some note]]              (note embeds become links)
//!   [[folder/Note|alias]]   → [[Note|alias]]             (Margin links by note title)
//!   ![](../assets/pic.png)  → ![](attachments/pic.png)   (relative files are copied too)
//!   Board.canvas            → a note that opens as a canvas, with the same cards and connections
use crate::core::{to_record, Core, FileTimes, Res};
use crate::util::*;
use once_cell::sync::Lazy;
use regex::{Captures, Regex};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const EMBEDDABLE: [&str; 9] = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".bmp", ".pdf"];

fn canvas_color(c: &Value) -> Option<&'static str> {
    // Obsidian's numbered canvas colours: red, orange, yellow, green, cyan, purple.
    match js_string(c).as_str() {
        "1" => Some("pink"),
        "2" | "3" => Some("amber"),
        "4" => Some("green"),
        "5" => Some("blue"),
        "6" => Some("purple"),
        _ => None,
    }
}

fn file_hash(p: &Path) -> Option<String> {
    fs::read(p).ok().map(|d| sha1_hex(&d))
}

static SCHEME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^[a-z][a-z0-9+.-]*:|^#").unwrap());
static MD_END: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\.md$").unwrap());

fn strip_angle(s: &str) -> String {
    let s = s.strip_prefix('<').unwrap_or(s);
    s.strip_suffix('>').unwrap_or(s).to_string()
}

fn before_query(s: &str) -> &str {
    s.split(['#', '?']).next().unwrap_or(s)
}

fn note_name(target: &str) -> String {
    MD_END.replace(basename(target.trim()), "").to_string()
}

struct Importer {
    source: PathBuf,
    vault: PathBuf,
    attachments: String,
    files: HashSet<String>,
    by_name: HashMap<String, String>,
    copied: HashMap<String, String>,
    missing: usize,
}

impl Importer {
    fn walk(&mut self, dir: &Path, rel: &str, notes: &mut Vec<String>, canvases: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let r = if rel.is_empty() { name.clone() } else { format!("{}/{}", rel, name) };
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                self.walk(&e.path(), &r, notes, canvases);
            } else if !ft.is_file() {
                continue;
            } else if name.to_lowercase().ends_with(".md") {
                notes.push(r);
            } else if name.to_lowercase().ends_with(".canvas") {
                canvases.push(r);
            } else {
                self.files.insert(r.clone());
                let key = name.to_lowercase();
                // Obsidian resolves a bare file name to the shortest matching path.
                if self.by_name.get(&key).is_none_or(|p| r.len() < p.len()) {
                    self.by_name.insert(key, r);
                }
            }
        }
    }

    /// Copy a referenced file into the attachments folder (once) and return its new path, or None if it cannot be found.
    fn attach(&mut self, reference: &str, note_dir: &str) -> Option<String> {
        let mut wanted = strip_angle(reference.trim());
        if let Ok(d) = urlencoding::decode(&wanted) {
            wanted = d.to_string();
        }
        let wanted = before_query(&wanted).to_string();
        let candidates = [normalize(&join(note_dir, &wanted)), normalize(&wanted), self.by_name.get(&basename(&wanted).to_lowercase()).cloned().unwrap_or_default()];
        let found = candidates.into_iter().find(|c| !c.is_empty() && self.files.contains(c))?;
        if let Some(r) = self.copied.get(&found) {
            return Some(r.clone());
        }
        let from = self.source.join(&found);
        let ext = extname(&found).to_lowercase();
        static NOT_SAFE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^A-Za-z0-9_-]+").unwrap());
        static EDGES: Lazy<Regex> = Lazy::new(|| Regex::new(r"^-+|-+$").unwrap());
        let stem = basename_without(&found, extname(&found));
        let base = EDGES.replace_all(&NOT_SAFE.replace_all(stem, "-"), "").to_string();
        let base = slice16(&base, 80);
        let base = if base.is_empty() { "file".to_string() } else { base };
        let _ = fs::create_dir_all(self.vault.join(&self.attachments));
        let mut rel;
        let mut i = 1;
        loop {
            rel = format!("{}/{}{}", self.attachments, if i == 1 { base.clone() } else { format!("{}-{}", base, i) }, ext);
            let target = self.vault.join(&rel);
            if !target.exists() {
                fs::copy(&from, &target).ok()?;
                break;
            }
            // Importing the same vault twice should not duplicate its files.
            if file_hash(&target) == file_hash(&from) {
                break;
            }
            i += 1;
        }
        let rel = rel.replace(' ', "%20");
        self.copied.insert(found, rel.clone());
        Some(rel)
    }

    /// Rewrite Obsidian-specific syntax in one piece of markdown. Fenced code is left alone.
    fn convert(&mut self, text: &str, note_dir: &str) -> String {
        static FENCE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^```(?s:.*?)^```[^\n]*$|^~~~(?s:.*?)^~~~[^\n]*$").unwrap());
        let mut out = String::new();
        let mut last = 0;
        for m in FENCE.find_iter(text) {
            out.push_str(&self.convert_prose(&text[last..m.start()], note_dir));
            out.push_str(m.as_str());
            last = m.end();
        }
        out.push_str(&self.convert_prose(&text[last..], note_dir));
        out
    }

    fn convert_prose(&mut self, text: &str, note_dir: &str) -> String {
        static EMBED_REF: Lazy<Regex> = Lazy::new(|| Regex::new(r"!\[\[([^\]\n|]+)").unwrap());
        static LINK_REF: Lazy<Regex> = Lazy::new(|| Regex::new(r"\]\(\s*(<[^>\n]+>|[^)\s]+)").unwrap());
        static EMBED: Lazy<Regex> = Lazy::new(|| Regex::new(r"!\[\[([^\]\n]+)\]\]").unwrap());
        static WIKI: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[\[([^\]\n|#]+)([#|][^\]\n]*)?\]\]").unwrap());
        static MDLINK: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(!?)\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)((?:\s+"[^"\n]*")?)\s*\)"#).unwrap());
        static WIDTH: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d+)(x\d+)?$").unwrap());

        // Resolve every referenced file first.
        let mut refs: Vec<String> = Vec::new();
        for c in EMBED_REF.captures_iter(text) {
            refs.push(c[1].split('#').next().unwrap_or("").trim().to_string());
        }
        for c in LINK_REF.captures_iter(text) {
            refs.push(c[1].to_string());
        }
        let mut resolved: HashMap<String, Option<String>> = HashMap::new();
        for r in refs {
            if resolved.contains_key(&r) {
                continue;
            }
            let ext = extname(before_query(&strip_angle(&r))).to_lowercase();
            // Web links, anchors and links to other notes are not files to copy.
            if ext.is_empty() || ext == ".md" || SCHEME.is_match(&r) {
                continue;
            }
            let v = self.attach(&r, note_dir);
            resolved.insert(r, v);
        }

        let mut missing = 0;
        let step1 = EMBED.replace_all(text, |c: &Captures| {
            let whole = c[0].to_string();
            let inner = &c[1];
            let mut parts = inner.split('|');
            let target = parts.next().unwrap_or("");
            let options: Vec<&str> = parts.collect();
            let file = target.split('#').next().unwrap_or("").trim();
            let ext = extname(file).to_lowercase();
            if ext.is_empty() || ext == ".md" {
                let anchor = if target.contains('#') { format!("#{}", target.splitn(2, '#').nth(1).unwrap_or("")) } else { String::new() };
                return format!("[[{}{}]]", note_name(file), anchor);
            }
            let Some(Some(rel)) = resolved.get(file) else {
                missing += 1;
                return whole;
            };
            let label = basename_without(file, extname(file)).replace(['[', ']', '|'], " ");
            let width = options.iter().find_map(|o| WIDTH.captures(o.trim()).map(|w| w[1].to_string()));
            if EMBEDDABLE.contains(&ext.as_str()) {
                format!("![{}{}]({})", label, width.map(|w| format!("|{}", w)).unwrap_or_default(), rel)
            } else {
                format!("[{}]({})", basename(file), rel)
            }
        });
        let step1 = step1.to_string();
        let step2 = WIKI.replace_all(&step1, |c: &Captures| {
            let whole = c[0].to_string();
            // Not an embed: Obsidian's ![[…]] were all handled above.
            if step1[..c.get(0).unwrap().start()].ends_with('!') {
                return whole;
            }
            let target = &c[1];
            let rest = c.get(2).map(|m| m.as_str()).unwrap_or("");
            if target.contains('/') || MD_END.is_match(target.trim()) {
                format!("[[{}{}]]", note_name(target), rest)
            } else {
                whole
            }
        });
        let step3 = MDLINK.replace_all(&step2, |c: &Captures| {
            let whole = c[0].to_string();
            let (bang, label, url, title) = (&c[1], &c[2], &c[3], &c[4]);
            if SCHEME.is_match(url) {
                return whole;
            }
            let clean = before_query(&strip_angle(url)).to_string();
            if MD_END.is_match(&clean) {
                let name = urlencoding::decode(&clean).map(|d| d.to_string()).unwrap_or(clean.clone());
                let n = note_name(&name);
                return format!("[[{}{}]]", n, if !label.is_empty() && label != n { format!("|{}", label) } else { String::new() });
            }
            match resolved.get(url) {
                None => whole,
                Some(None) => {
                    missing += 1;
                    whole
                }
                Some(Some(rel)) => format!("{}[{}]({}{})", bang, label, rel, title),
            }
        });
        let out = step3.to_string();
        self.missing += missing;
        out
    }

    fn canvas_to_markdown(&mut self, raw: &str, note_dir: &str) -> Result<String, String> {
        let data: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let mut cards = Vec::new();
        let mut ids: HashMap<String, String> = HashMap::new();
        let empty = vec![];
        for node in data.get("nodes").and_then(|n| n.as_array()).unwrap_or(&empty) {
            let typ = node.get("type").and_then(|t| t.as_str()).unwrap_or("");
            let mut text = String::new();
            match typ {
                "text" => text = self.convert(&node.get("text").map(js_string_or_empty).unwrap_or_default(), note_dir),
                "link" => {
                    let u = node.get("url").map(js_string).unwrap_or_else(|| "undefined".into());
                    text = format!("[{}]({})", u, u);
                }
                "file" => {
                    let file = node.get("file").map(js_string_or_empty).unwrap_or_default();
                    text = if MD_END.is_match(&file) { format!("[[{}]]", note_name(&file)) } else { self.convert_prose(&format!("![[{}]]", file), note_dir) };
                }
                "group" => {
                    if let Some(l) = node.get("label").filter(|l| truthy(Some(l))) {
                        text = format!("**{}**", js_string(l));
                    }
                }
                _ => {}
            }
            if text.trim().is_empty() || typ == "group" {
                continue;
            }
            let id = format!("c{}", cards.len() + 1);
            ids.insert(node.get("id").map(js_string).unwrap_or_default(), id.clone());
            let n = |k: &str, d: i64| node.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).filter(|f| f.is_finite()).map(|f| f.round() as i64).unwrap_or(d);
            let color = node.get("color").and_then(canvas_color);
            cards.push(format!(
                "<!-- card id={} x={} y={} w={} h={}{} -->\n{}\n<!-- /card -->",
                id,
                n("x", 0),
                n("y", 0),
                n("width", 260).max(140),
                n("height", 140).max(60),
                color.map(|c| format!(" color={}", c)).unwrap_or_default(),
                text.trim()
            ));
        }
        for e in data.get("edges").and_then(|n| n.as_array()).unwrap_or(&empty) {
            let from = e.get("fromNode").map(js_string).unwrap_or_default();
            let to = e.get("toNode").map(js_string).unwrap_or_default();
            if let (Some(a), Some(b)) = (ids.get(&from), ids.get(&to)) {
                cards.push(format!("<!-- edge from={} to={} -->", a, b));
            }
        }
        Ok(format!("\n\n<!-- canvas -->\n{}", cards.join("\n")))
    }
}

fn js_string_or_empty(v: &Value) -> String {
    crate::core::js_string_or_empty(v)
}

pub fn import(core: &mut Core, source: &Path, dest: &str) -> Res<Value> {
    let mut imp = Importer {
        source: source.to_path_buf(),
        vault: core.vault.clone(),
        attachments: core.attachments(),
        files: HashSet::new(),
        by_name: HashMap::new(),
        copied: HashMap::new(),
        missing: 0,
    };
    let mut notes = Vec::new();
    let mut canvases = Vec::new();
    imp.walk(source, "", &mut notes, &mut canvases);
    static DAY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap());
    let folder_for = |rel: &str| {
        let d = dirname(rel);
        [dest.to_string(), if d == "." { String::new() } else { d }].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("/")
    };
    let mut imported = 0;
    let mut boards = 0;
    let mut failed: Vec<String> = Vec::new();

    for rel in &notes {
        let file = source.join(rel);
        let result = (|| -> Result<(), String> {
            let raw = fs::read(&file).map_err(|e| e.to_string())?;
            let raw = String::from_utf8_lossy(&raw);
            let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
            let mut rec = to_record(rel, &raw, &FileTimes::of(&meta));
            let d = dirname(rel);
            let dir = if d == "." { String::new() } else { d };
            rec.id = new_id();
            rec.title = basename_without(rel, extname(rel)).to_string();
            rec.content = imp.convert(&rec.content, &dir);
            if rec.typ == "note" && DAY.is_match(&rec.title) && !core.notes.values().any(|n| n.typ == "daily" && n.title == rec.title) {
                rec.typ = "daily".into();
            }
            rec.path = core.free_path(&folder_for(rel), &rec.title, None).map_err(|e| e.message)?;
            core.write_record(&mut rec).map_err(|e| e.message)?;
            Ok(())
        })();
        match result {
            Ok(()) => imported += 1,
            Err(e) => failed.push(format!("{}: {}", rel, e)),
        }
    }

    for rel in &canvases {
        let file = source.join(rel);
        let result = (|| -> Result<(), String> {
            let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
            let d = dirname(rel);
            let dir = if d == "." { String::new() } else { d };
            let title = basename_without(rel, extname(rel)).to_string();
            let mut rec = to_record(rel, "", &FileTimes::of(&meta));
            rec.id = new_id();
            rec.title = title.clone();
            rec.view = Some("canvas".into());
            rec.content = imp.canvas_to_markdown(&fs::read_to_string(&file).map_err(|e| e.to_string())?, &dir)?;
            rec.path = core.free_path(&folder_for(rel), &title, None).map_err(|e| e.message)?;
            core.write_record(&mut rec).map_err(|e| e.message)?;
            Ok(())
        })();
        match result {
            Ok(()) => boards += 1,
            Err(e) => failed.push(format!("{}: {}", rel, e)),
        }
    }

    Ok(json!({
        "imported": imported,
        "canvases": boards,
        "attachments": imp.copied.len(),
        "missing": imp.missing,
        "unused": imp.files.len() - imp.copied.len(),
        "failed": failed,
    }))
}
