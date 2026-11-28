//! Front matter in and out.
//!
//! Reading uses serde_yaml (YAML 1.2 core types, as js-yaml's JSON schema did). Writing is a port of the parts of
//! js-yaml 4's `dump` that front matter uses (block mappings and sequences, plain, single-quoted, double-quoted and
//! literal scalars, `lineWidth: -1`), so a note saved by this server has exactly the header the Node server wrote:
//! a file is not rewritten just because the program that saves it changed.
use serde_json::{Map, Number, Value};

const INDENT: usize = 2;

/// Parse front matter text into a JSON value. Integral floats become integers (JavaScript has one number type).
pub fn parse(text: &str) -> Option<Value> {
    let v: serde_yaml::Value = serde_yaml::from_str(text).ok()?;
    let mut out = to_json(v);
    // js-yaml read a plain `id: 0123456789` as the number 123456789 where YAML 1.2 keeps text; ids (and so tabs,
    // history and folds) must not change with the program that reads them, so top-level plain values follow js-yaml.
    if let Value::Object(m) = &mut out {
        for (k, v) in m.iter_mut() {
            let Value::String(s) = v else { continue };
            if !is_int(s) {
                continue;
            }
            let plain = text.lines().any(|line| {
                line.strip_prefix(k.as_str()).and_then(|r| r.strip_prefix(':')).is_some_and(|r| {
                    let r = r.trim();
                    let r = r.split(" #").next().unwrap_or(r).trim();
                    r == s
                })
            });
            if plain {
                if let Some(n) = js_int(s) {
                    *v = n;
                }
            }
        }
    }
    Some(out)
}

/// js-yaml's reading of an integer: sign, then 0b / 0x / 0o or decimal (leading zeros allowed).
fn js_int(s: &str) -> Option<Value> {
    let (sign, body) = match s.as_bytes().first() {
        Some(b'-') => (-1.0, &s[1..]),
        Some(b'+') => (1.0, &s[1..]),
        _ => (1.0, s),
    };
    let f = if body == "0" {
        0.0
    } else if let Some(b) = body.strip_prefix("0b") {
        i64::from_str_radix(b, 2).ok()? as f64
    } else if let Some(b) = body.strip_prefix("0x") {
        i64::from_str_radix(b, 16).ok()? as f64
    } else if let Some(b) = body.strip_prefix("0o") {
        i64::from_str_radix(b, 8).ok()? as f64
    } else {
        body.parse::<f64>().ok()?
    };
    let f = sign * f;
    if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
        Some(Value::Number((f as i64).into()))
    } else {
        Number::from_f64(f).map(Value::Number)
    }
}

fn to_json(v: serde_yaml::Value) -> Value {
    use serde_yaml::Value as Y;
    match v {
        Y::Null => Value::Null,
        Y::Bool(b) => Value::Bool(b),
        Y::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::Number(i.into())
            } else if let Some(u) = n.as_u64() {
                Value::Number(u.into())
            } else {
                let f = n.as_f64().unwrap_or(f64::NAN);
                if f.is_finite() && f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
                    Value::Number((f as i64).into())
                } else {
                    Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)
                }
            }
        }
        Y::String(s) => Value::String(s),
        Y::Sequence(s) => Value::Array(s.into_iter().map(to_json).collect()),
        Y::Mapping(m) => {
            let mut out = Map::new();
            for (k, v) in m {
                let key = match k {
                    Y::String(s) => s,
                    other => crate::util::js_string(&to_json(other)),
                };
                out.insert(key, to_json(v));
            }
            Value::Object(out)
        }
        Y::Tagged(t) => to_json(t.value),
    }
}

/// `yaml.dump(data, { lineWidth: -1 })` for a mapping: the text between the two `---` lines, ending in a newline.
pub fn dump(data: &Map<String, Value>) -> String {
    let mut out = String::new();
    write_mapping(&mut out, 0, data, true);
    if data.is_empty() {
        out.push_str("{}");
    }
    out.push('\n');
    out
}

fn next_line(out: &mut String, level: usize) {
    out.push('\n');
    for _ in 0..INDENT * level {
        out.push(' ');
    }
}

/// What a value is written as, or None when js-yaml would skip it.
fn node(level: usize, v: &Value, block: bool, compact: bool, iskey: bool) -> String {
    match v {
        Value::Object(m) => {
            let mut s = String::new();
            if block && !m.is_empty() {
                write_mapping(&mut s, level, m, compact);
            } else {
                write_flow_mapping(&mut s, level, m);
            }
            s
        }
        Value::Array(a) => {
            let mut s = String::new();
            if block && !a.is_empty() {
                write_sequence(&mut s, level, a, compact);
            } else {
                write_flow_sequence(&mut s, level, a);
            }
            s
        }
        Value::String(st) => scalar(st, level, iskey, block),
        Value::Null => "null".into(),
        Value::Bool(b) => if *b { "true" } else { "false" }.into(),
        Value::Number(n) => number(n),
    }
}

fn number(n: &Number) -> String {
    if let Some(i) = n.as_i64() {
        return i.to_string();
    }
    if let Some(u) = n.as_u64() {
        return u.to_string();
    }
    let f = n.as_f64().unwrap_or(0.0);
    if f.fract() == 0.0 && f.abs() < 1e21 {
        return format!("{}", f as i64);
    }
    // A whole number this large is an integer to js-yaml, written as JavaScript writes it: 1e+21.
    if f.fract() == 0.0 && f.is_finite() {
        let s = format!("{:e}", f);
        return if s.contains("e-") { s } else { s.replacen('e', "e+", 1) };
    }
    let s = n.to_string();
    // js-yaml writes 1e+21 as 1.e+21 so it reads back as a float.
    if s.contains('e') && !s.contains('.') {
        s.replacen('e', ".e", 1)
    } else {
        s
    }
}

fn write_mapping(out: &mut String, level: usize, m: &Map<String, Value>, compact: bool) {
    let start = out.len();
    for (k, v) in m {
        let mut pair = String::new();
        if !compact || out.len() > start {
            next_line(&mut pair, level);
        }
        pair.push_str(&node(level + 1, &Value::String(k.clone()), true, true, true));
        let value = node(level + 1, v, true, false, false);
        if value.starts_with('\n') {
            pair.push(':');
        } else {
            pair.push_str(": ");
        }
        pair.push_str(&value);
        out.push_str(&pair);
    }
}

fn write_sequence(out: &mut String, level: usize, a: &[Value], compact: bool) {
    let start = out.len();
    for v in a {
        let value = node(level + 1, v, true, true, false);
        if !compact || out.len() > start {
            next_line(out, level);
        }
        if value.starts_with('\n') {
            out.push('-');
        } else {
            out.push_str("- ");
        }
        out.push_str(&value);
    }
}

fn write_flow_sequence(out: &mut String, level: usize, a: &[Value]) {
    let parts: Vec<String> = a.iter().map(|v| node(level, v, false, false, false)).collect();
    out.push('[');
    out.push_str(&parts.join(", "));
    out.push(']');
}

fn write_flow_mapping(out: &mut String, level: usize, m: &Map<String, Value>) {
    let parts: Vec<String> = m
        .iter()
        .map(|(k, v)| {
            let key = node(level, &Value::String(k.clone()), false, false, true);
            format!("{}: {}", key, node(level, v, false, false, false))
        })
        .collect();
    out.push('{');
    out.push_str(&parts.join(", "));
    out.push('}');
}

fn is_whitespace(c: u32) -> bool {
    c == 0x20 || c == 0x09
}

fn is_printable(c: u32) -> bool {
    (0x20..=0x7e).contains(&c)
        || ((0xa1..=0xd7ff).contains(&c) && c != 0x2028 && c != 0x2029)
        || ((0xe000..=0xfffd).contains(&c) && c != 0xfeff)
        || (0x10000..=0x10ffff).contains(&c)
}

fn is_ns_char_or_whitespace(c: u32) -> bool {
    is_printable(c) && c != 0xfeff && c != 0x0d && c != 0x0a
}

fn is_plain_safe(c: u32, prev: Option<u32>, inblock: bool) -> bool {
    let c_ns_ws = is_ns_char_or_whitespace(c);
    let c_ns = c_ns_ws && !is_whitespace(c);
    let flow = matches!(c, 0x2c | 0x5b | 0x5d | 0x7b | 0x7d);
    let base = (if inblock { c_ns_ws } else { c_ns_ws && !flow }) && c != 0x23 && !(prev == Some(0x3a) && !c_ns);
    base || prev.is_some_and(|p| is_ns_char_or_whitespace(p) && !is_whitespace(p) && c == 0x23) || (prev == Some(0x3a) && c_ns)
}

fn is_plain_safe_first(c: u32) -> bool {
    is_printable(c)
        && c != 0xfeff
        && !is_whitespace(c)
        && !matches!(
            c,
            0x2d | 0x3f | 0x3a | 0x2c | 0x5b | 0x5d | 0x7b | 0x7d | 0x23 | 0x26 | 0x2a | 0x21 | 0x7c | 0x3d | 0x3e | 0x27 | 0x22 | 0x25 | 0x40 | 0x60
        )
}

fn is_plain_safe_last(c: u32) -> bool {
    !is_whitespace(c) && c != 0x3a
}

const DEPRECATED_BOOLEANS: [&str; 16] = ["y", "Y", "yes", "Yes", "YES", "on", "On", "ON", "n", "N", "no", "No", "NO", "off", "Off", "OFF"];

static BASE60: once_cell::sync::Lazy<regex::Regex> =
    once_cell::sync::Lazy::new(|| regex::Regex::new(r"^[-+]?[0-9_]+(?::[0-9_]+)+(?:\.[0-9_]*)?$").unwrap());
static FLOAT: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
    regex::Regex::new(r"^(?:[-+]?(?:[0-9]+)(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?|\.[0-9]+(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$").unwrap()
});
static DATE: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| regex::Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$").unwrap());
static TIMESTAMP: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
    regex::Regex::new(r"^[0-9]{4}-[0-9][0-9]?-[0-9][0-9]?(?:[Tt]|[ \t]+)[0-9][0-9]?:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9][0-9]?(?::[0-9]{2})?))?$").unwrap()
});

fn is_int(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() {
        return false;
    }
    let mut i = 0;
    if b[0] == b'-' || b[0] == b'+' {
        i = 1;
    }
    if b.get(i) == Some(&b'0') {
        if i + 1 == b.len() {
            return true;
        }
        let rest: &[u8] = if b.len() > i + 2 { &b[i + 2..] } else { &[] };
        match b.get(i + 1) {
            Some(b'b') => return !rest.is_empty() && rest.iter().all(|c| *c == b'0' || *c == b'1'),
            Some(b'x') => return !rest.is_empty() && rest.iter().all(|c| c.is_ascii_hexdigit()),
            Some(b'o') => return !rest.is_empty() && rest.iter().all(|c| (b'0'..=b'7').contains(c)),
            _ => {}
        }
    }
    let digits = &b[i..];
    !digits.is_empty() && digits.iter().all(|c| c.is_ascii_digit())
}

fn is_float(s: &str) -> bool {
    FLOAT.is_match(s)
}

/// Would js-yaml read this plain text back as something other than a string?
fn ambiguous(s: &str) -> bool {
    matches!(s, "~" | "null" | "Null" | "NULL" | "true" | "True" | "TRUE" | "false" | "False" | "FALSE" | "<<")
        || is_int(s)
        || is_float(s)
        || DATE.is_match(s)
        || TIMESTAMP.is_match(s)
}

enum Style {
    Plain,
    Single,
    Literal,
    Double,
}

fn choose_style(s: &str, single_line_only: bool, inblock: bool) -> Style {
    let chars: Vec<u32> = s.chars().map(|c| c as u32).collect();
    let mut plain = is_plain_safe_first(chars[0]) && is_plain_safe_last(*chars.last().unwrap());
    let mut prev: Option<u32> = None;
    let mut has_line_break = false;
    for &c in &chars {
        if !single_line_only && c == 0x0a {
            has_line_break = true;
        } else if !is_printable(c) {
            return Style::Double;
        }
        plain = plain && is_plain_safe(c, prev, inblock);
        prev = Some(c);
    }
    if !has_line_break {
        if plain && !ambiguous(s) {
            return Style::Plain;
        }
        return Style::Single;
    }
    Style::Literal
}

fn indent_string(s: &str, spaces: usize) -> String {
    let ind = " ".repeat(spaces);
    let mut out = String::new();
    for line in s.split_inclusive('\n') {
        if !line.is_empty() && line != "\n" {
            out.push_str(&ind);
        }
        out.push_str(line);
    }
    out
}

fn escape(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        let c = ch as u32;
        let seq = match c {
            0x00 => Some("\\0"),
            0x07 => Some("\\a"),
            0x08 => Some("\\b"),
            0x09 => Some("\\t"),
            0x0a => Some("\\n"),
            0x0b => Some("\\v"),
            0x0c => Some("\\f"),
            0x0d => Some("\\r"),
            0x1b => Some("\\e"),
            0x22 => Some("\\\""),
            0x5c => Some("\\\\"),
            0x85 => Some("\\N"),
            0xa0 => Some("\\_"),
            0x2028 => Some("\\L"),
            0x2029 => Some("\\P"),
            _ => None,
        };
        if let Some(seq) = seq {
            out.push_str(seq);
        } else if is_printable(c) {
            out.push(ch);
        } else if c <= 0xff {
            out.push_str(&format!("\\x{:02X}", c));
        } else if c <= 0xffff {
            out.push_str(&format!("\\u{:04X}", c));
        } else {
            out.push_str(&format!("\\U{:08X}", c));
        }
    }
    out
}

fn scalar(s: &str, level: usize, iskey: bool, inblock: bool) -> String {
    if s.is_empty() {
        return "''".into();
    }
    if DEPRECATED_BOOLEANS.contains(&s) || BASE60.is_match(s) {
        return format!("'{}'", s);
    }
    let indent = INDENT * level.max(1);
    match choose_style(s, iskey, inblock) {
        Style::Plain => s.to_string(),
        Style::Single => format!("'{}'", s.replace('\'', "''")),
        Style::Double => format!("\"{}\"", escape(s)),
        Style::Literal => {
            let leading_space = s.trim_start_matches('\n').starts_with(' ');
            let clip = s.ends_with('\n');
            let keep = clip && (s.ends_with("\n\n") || s == "\n");
            let chomp = if keep { "+" } else if clip { "" } else { "-" };
            let mut body = indent_string(s, indent);
            if body.ends_with('\n') {
                body.pop();
            }
            format!("|{}{}\n{}", if leading_space { INDENT.to_string() } else { String::new() }, chomp, body)
        }
    }
}
