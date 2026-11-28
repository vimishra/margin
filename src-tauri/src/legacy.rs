// The page's settings as the Electron app kept them (Chromium's local storage, a LevelDB in the app's folder), so
// tabs, settings, saved filters and the rest come across the first time this app starts. Only read, from a copy, so
// a running Electron Margin (which locks its database) is not disturbed.
use rusty_leveldb::{LdbIterator, Options, DB};
use serde_json::{Map, Value};
use std::path::Path;

/// Chromium's keys are "_" + origin + "\0" + "\x01" + key; values start with 0 (UTF-16) or 1 (Latin-1).
fn decode(bytes: &[u8]) -> Option<String> {
    let (kind, rest) = bytes.split_first()?;
    match kind {
        1 => Some(rest.iter().map(|b| *b as char).collect()),
        0 => {
            let units: Vec<u16> = rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16(&units).ok()
        }
        _ => None,
    }
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        if e.file_name() == "LOCK" || !e.file_type()?.is_file() {
            continue;
        }
        std::fs::copy(e.path(), to.join(e.file_name()))?;
    }
    Ok(())
}

pub fn read(profile: &Path) -> Map<String, Value> {
    let mut out = Map::new();
    let source = profile.join("Local Storage").join("leveldb");
    if !source.exists() {
        return out;
    }
    let copy = std::env::temp_dir().join(format!("margin-legacy-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&copy);
    if copy_dir(&source, &copy).is_err() {
        return out;
    }
    let opts = Options { create_if_missing: false, ..Default::default() };
    if let Ok(mut db) = DB::open(&copy, opts) {
        if let Ok(mut it) = db.new_iter() {
            // The app's own origin, port 43117 first: a second copy on another port is a test.
            let mut found: Vec<(u16, String, String)> = Vec::new();
            while let Some((k, v)) = it.next() {
                let Some(rest) = k.strip_prefix(b"_http://127.0.0.1:") else { continue };
                let Some(nul) = rest.iter().position(|b| *b == 0) else { continue };
                let Ok(port) = std::str::from_utf8(&rest[..nul]).unwrap_or("").parse::<u16>() else { continue };
                let Some(key) = decode(&rest[nul + 1..]) else { continue };
                if !key.starts_with("margin.") {
                    continue;
                }
                if let Some(value) = decode(&v) {
                    found.push((port, key, value));
                }
            }
            let best = found.iter().map(|f| f.0).min_by_key(|p| if *p == 43117 { 0 } else { *p as u32 + 1 });
            for (port, key, value) in found {
                if Some(port) == best {
                    out.insert(key, Value::String(value));
                }
            }
        }
    }
    let _ = std::fs::remove_dir_all(&copy);
    out
}

#[cfg(test)]
mod tests {
    /// Reads the Electron profile named by MARGIN_LEGACY_PROFILE (from a copy) and lists only the keys it found.
    #[test]
    fn reads_an_electron_profile() {
        let Ok(profile) = std::env::var("MARGIN_LEGACY_PROFILE") else { return };
        let found = super::read(std::path::Path::new(&profile));
        let mut keys: Vec<String> = found.iter().map(|(k, v)| format!("{} ({} chars)", k, v.as_str().map(|s| s.len()).unwrap_or(0))).collect();
        keys.sort();
        println!("{} keys: {}", keys.len(), keys.join(", "));
        assert!(!found.is_empty());
    }
}
