//! Small helpers that behave as their JavaScript counterparts did in the Node server, so names, dates and paths come
//! out the same.
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::time::{SystemTime, UNIX_EPOCH};

/// `String(value)` in JavaScript.
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                if n.is_f64() && f.fract() == 0.0 && f.abs() < 1e21 {
                    return format!("{}", f as i64);
                }
            }
            n.to_string()
        }
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// JavaScript truthiness.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(_) => true,
    }
}

pub fn sha1_hex(data: &[u8]) -> String {
    hex::encode(Sha1::digest(data))
}

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::getrandom(&mut buf).expect("random bytes");
    hex::encode(buf)
}

pub fn new_id() -> String {
    random_hex(5)
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// `Date.prototype.toISOString()`.
pub fn iso_string(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn now_iso() -> String {
    iso_string(Utc::now())
}

pub fn system_time_iso(t: SystemTime) -> String {
    iso_string(DateTime::<Utc>::from(t))
}

pub fn ms_iso(ms: i64) -> String {
    iso_string(Utc.timestamp_millis_opt(ms).single().unwrap_or_else(Utc::now))
}

/// `new Date(v).toISOString()` for the forms front matter holds; None for what JavaScript calls an invalid date.
pub fn iso(v: Option<&Value>) -> Option<String> {
    if !truthy(v) {
        return None;
    }
    match v? {
        Value::Number(n) => n.as_f64().and_then(|ms| Utc.timestamp_millis_opt(ms as i64).single()).map(iso_string),
        Value::String(s) => parse_date(s).map(iso_string),
        _ => None,
    }
}

pub fn parse_date(s: &str) -> Option<DateTime<Utc>> {
    let s = s.trim();
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.with_timezone(&Utc));
    }
    // A date alone is midnight UTC, as in JavaScript.
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0)?));
    }
    for f in ["%Y-%m-%dT%H:%M:%S%.f%:z", "%Y-%m-%d %H:%M:%S%.f%:z", "%Y-%m-%dT%H:%M%:z", "%Y-%m-%dT%H:%M:%S%.fZ", "%Y-%m-%dT%H:%MZ"] {
        if let Ok(d) = DateTime::parse_from_str(s, f) {
            return Some(d.with_timezone(&Utc));
        }
    }
    // A date and time without a zone is local time.
    for f in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%d %H:%M"] {
        if let Ok(d) = NaiveDateTime::parse_from_str(s, f) {
            return Local.from_local_datetime(&d).earliest().map(|d| d.with_timezone(&Utc));
        }
    }
    None
}

/// The first `n` UTF-16 code units of a string, as `String.prototype.slice(0, n)` (never splitting a character).
pub fn slice16(s: &str, n: usize) -> String {
    let mut count = 0;
    let mut out = String::new();
    for c in s.chars() {
        count += c.len_utf16();
        if count > n {
            break;
        }
        out.push(c);
    }
    out
}

static BAD_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r#"[/\\:*?"<>|#^\[\]]"#).unwrap());
static SPACES: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

pub fn sanitize_name(name: &str) -> String {
    let s = BAD_NAME.replace_all(name, " ");
    let s = SPACES.replace_all(&s, " ");
    let s = s.trim().trim_start_matches('.');
    let s = slice16(s, 120);
    let s = s.trim();
    if s.is_empty() {
        "Untitled".into()
    } else {
        s.to_string()
    }
}

pub fn sanitize_folder(folder: &str) -> String {
    folder.split('/').map(|s| s.trim()).filter(|s| !s.is_empty()).map(sanitize_name).collect::<Vec<_>>().join("/")
}

/// `path.posix.dirname`.
pub fn dirname(p: &str) -> String {
    match p.rfind('/') {
        Some(0) => "/".into(),
        Some(i) => p[..i].to_string(),
        None => ".".into(),
    }
}

/// `path.posix.basename(p)`.
pub fn basename(p: &str) -> &str {
    let p = p.trim_end_matches('/');
    p.rsplit('/').next().unwrap_or(p)
}

/// `path.posix.basename(p, ext)`: the suffix is removed only when it matches exactly and is not the whole name.
pub fn basename_without<'a>(p: &'a str, ext: &str) -> &'a str {
    let b = basename(p);
    if b.len() > ext.len() && b.ends_with(ext) {
        &b[..b.len() - ext.len()]
    } else {
        b
    }
}

/// `path.extname`.
pub fn extname(p: &str) -> &str {
    let b = basename(p);
    match b.rfind('.') {
        Some(i) if i > 0 => &b[i..],
        _ => "",
    }
}

/// `path.posix.join` of two parts.
pub fn join(a: &str, b: &str) -> String {
    normalize(&if a.is_empty() { b.to_string() } else if b.is_empty() { a.to_string() } else { format!("{}/{}", a, b) })
}

/// `path.posix.normalize`.
pub fn normalize(p: &str) -> String {
    if p.is_empty() {
        return ".".into();
    }
    let absolute = p.starts_with('/');
    let trailing = p.ends_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for seg in p.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|l| *l != "..") {
                    parts.pop();
                } else if !absolute {
                    parts.push("..");
                }
            }
            s => parts.push(s),
        }
    }
    let mut out = parts.join("/");
    if out.is_empty() && !absolute {
        out = ".".into();
    }
    if trailing && out != "." {
        out.push('/');
    }
    if absolute {
        format!("/{}", out)
    } else {
        out
    }
}

/// Text compared as `localeCompare` roughly does: case and accents matter less than letters.
pub fn locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| b.cmp(a))
}
