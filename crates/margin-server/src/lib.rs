//! Margin's local server: the HTTP API over the notes folder, the notes' files, the guides and the app itself.
//! The desktop app runs it in-process; `margin-web` runs it on its own for the browser.
pub mod core;
mod obsidian;
mod themes;
pub mod util;
pub mod yaml;

use crate::core::{public_note, Core, HttpError, Res};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path as UrlPath, Query, Request, State},
    http::{header, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

#[derive(rust_embed::RustEmbed)]
#[folder = "../../dist"]
struct Dist;

#[derive(rust_embed::RustEmbed)]
#[folder = "../../docs"]
#[include = "*.html"]
struct Docs;

/// Where things are and how to start.
#[derive(Clone, Debug)]
pub struct Options {
    /// The notes folder.
    pub vault: PathBuf,
    /// This computer's own folder for version history and the trash.
    pub data: PathBuf,
    pub port: u16,
    /// Serve the API only (the page comes from Vite's dev server, which passes /api, /files and /docs on).
    pub api_only: bool,
}

/// The desktop app's own folder: ~/Library/Application Support/Margin on a Mac, ~/.config/Margin on Linux.
pub fn app_folder() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".config")).join("Margin")
}

/// The notes folder chosen in the desktop app, when it is there.
pub fn desktop_vault() -> Option<PathBuf> {
    let text = std::fs::read_to_string(app_folder().join("config.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let dir = v.get("vaultDir")?.as_str()?.to_string();
    if dir.is_empty() {
        return None;
    }
    if Path::new(&dir).exists() {
        return Some(PathBuf::from(dir));
    }
    eprintln!("\n  The notes folder chosen in the desktop app is missing: {}\n  Using ./vault instead.", dir);
    None
}

/// `path.resolve`: absolute, without following links.
pub fn resolve(p: &Path) -> PathBuf {
    let abs = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let s = crate::util::normalize(&abs.to_string_lossy());
    let s = if s.len() > 1 { s.trim_end_matches('/').to_string() } else { s };
    PathBuf::from(s)
}

struct App {
    core: Mutex<Core>,
    themes: themes::Themes,
    client: reqwest::Client,
    vault: PathBuf,
}

type Shared = State<Arc<App>>;

impl IntoResponse for HttpError {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        if status.is_server_error() {
            eprintln!("{}", self.message);
        }
        let body = self.body.unwrap_or_else(|| json!({ "error": if self.message.is_empty() { "Server error".into() } else { self.message } }));
        (status, Json(body)).into_response()
    }
}

/// Run a piece of work on the notes folder: off the async threads, one at a time.
async fn with<T: Send + 'static>(app: &Arc<App>, f: impl FnOnce(&mut Core) -> Res<T> + Send + 'static) -> Res<T> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let mut core = app.core.lock().unwrap_or_else(|p| p.into_inner());
        f(&mut core)
    })
    .await
    .map_err(|e| HttpError::new(500, e.to_string()))?
}

/// The names this server answers to. It listens on 127.0.0.1 only, so a request naming any other host was sent to a
/// name that merely points here (DNS rebinding): a web page elsewhere trying to read the notes through the browser.
fn local_host(host: &str) -> bool {
    let name = match host.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or(""),
        None => host.rsplit_once(':').map_or(host, |(name, port)| if port.chars().all(|c| c.is_ascii_digit()) { name } else { host }),
    };
    matches!(name.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "::1")
}

/// Whether a request is answered: only Margin's own page, and programs on this computer, may ask.
/// - Every request must name this computer as its host (see `local_host`).
/// - The notes (`/api`, `/files`) are further kept from other web pages open in a browser here. A browser says where
///   a request comes from: `Origin` must be this server's own address, and `Sec-Fetch-Site`, where the browser sends
///   it, must be `same-origin` (Margin's page) or `none` (the address typed or opened by hand). A program that is
///   not a browser (curl, a script) sends neither and is answered: it can read the notes folder itself anyway.
/// The page and the guides hold nothing of the notes, so a link to them from elsewhere still opens.
fn may_ask(path: &str, host: Option<&str>, origin: Option<&str>, fetch_site: Option<&str>) -> bool {
    let Some(host) = host.filter(|h| local_host(h)) else { return false };
    if !(path == "/api" || path.starts_with("/api/") || path == "/files" || path.starts_with("/files/")) {
        return true;
    }
    if let Some(site) = fetch_site {
        if site != "same-origin" && site != "none" {
            return false;
        }
    }
    match origin {
        Some(o) => o.eq_ignore_ascii_case(&format!("http://{}", host)),
        None => true,
    }
}

async fn guard(req: Request, next: axum::middleware::Next) -> Response {
    let ok = {
        let h = |name: &str| req.headers().get(name).and_then(|v| v.to_str().ok());
        // HTTP/2 has no Host header: the address is in the request line.
        let host = h("host").or_else(|| req.uri().authority().map(|a| a.as_str()));
        may_ask(req.uri().path(), host, h("origin"), h("sec-fetch-site"))
    };
    if ok {
        next.run(req).await
    } else {
        (StatusCode::FORBIDDEN, Json(json!({ "error": "Margin only answers its own page." }))).into_response()
    }
}

/// What the page may load, sent with index.html. Everything comes from this server; pictures, sound, video and
/// frames from the web are not loaded (a picture on another server tells that server when the note was opened)
/// unless the notes folder's setting allows them. The page talks only to this server (`connect-src`), and to the
/// desktop app it runs in (`ipc:`). Scripts come only from the server's own files, never inline (the theme set before
/// first paint is public/theme-boot.js), so a script slipped into a note could not run. Styles are set inline
/// throughout (the editor, a tag's colour), so inline styles are allowed.
fn content_policy(remote: bool) -> String {
    let web = if remote { " https: http:" } else { "" };
    format!(
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; \
         img-src 'self' data: blob:{web}; media-src 'self' data: blob:{web}; frame-src 'self' blob:{web}; \
         connect-src 'self' ipc: http://ipc.localhost; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'"
    )
}

/// The JSON body of a request, as Express gave it: `{}` when there is none.
fn body(b: &Bytes) -> Res<Map<String, Value>> {
    if b.iter().all(|c| c.is_ascii_whitespace()) {
        return Ok(Map::new());
    }
    match serde_json::from_slice::<Value>(b) {
        Ok(Value::Object(o)) => Ok(o),
        Ok(_) => Ok(Map::new()),
        Err(e) => Err(HttpError::new(400, e.to_string())),
    }
}

type JsonRes = Res<Json<Value>>;

async fn state(State(app): Shared) -> JsonRes {
    with(&app, |c| {
        c.reload_config();
        c.scan()?;
        Ok(Json(json!({ "notes": c.public_notes(), "folders": c.folders, "vault": c.vault_str, "local": c.local.to_string_lossy(), "config": c.config })))
    })
    .await
}

async fn create_note(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| c.create_note(&b).map(Json)).await
}

async fn update_note(State(app): Shared, UrlPath(id): UrlPath<String>, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| c.update_note(&id, &b).map(Json)).await
}

async fn delete_note(State(app): Shared, UrlPath(id): UrlPath<String>) -> JsonRes {
    with(&app, move |c| {
        let trashed = if c.notes.contains(&id) { Some(c.trash_file(&id)?) } else { None };
        Ok(Json(json!({ "ok": true, "trashed": trashed })))
    })
    .await
}

async fn fresh(State(app): Shared, UrlPath(id): UrlPath<String>) -> JsonRes {
    with(&app, move |c| c.fresh(&id).map(Json)).await
}

async fn versions(State(app): Shared, UrlPath(id): UrlPath<String>) -> JsonRes {
    with(&app, move |c| Ok(Json(json!({ "versions": c.list_versions(&id) })))).await
}

async fn version(State(app): Shared, UrlPath((id, ts)): UrlPath<(String, String)>) -> JsonRes {
    with(&app, move |c| {
        let ts: i64 = ts.parse().map_err(|_| HttpError::new(404, "Version not found"))?;
        Ok(Json(json!({ "content": c.read_version(&id, ts)? })))
    })
    .await
}

async fn trash_list(State(app): Shared) -> JsonRes {
    with(&app, |c| Ok(Json(json!({ "items": c.list_trash() })))).await
}

async fn trash_read(State(app): Shared, UrlPath(file): UrlPath<String>) -> JsonRes {
    with(&app, move |c| Ok(Json(json!({ "content": c.read_trashed(&file)? })))).await
}

async fn trash_restore(State(app): Shared, UrlPath(file): UrlPath<String>) -> JsonRes {
    with(&app, move |c| {
        let note = c.restore_trash(&file)?;
        Ok(Json(json!({ "note": note, "notes": c.public_notes(), "folders": c.folders })))
    })
    .await
}

async fn trash_delete(State(app): Shared, UrlPath(file): UrlPath<String>) -> JsonRes {
    with(&app, move |c| {
        c.remove_trash(&[file])?;
        Ok(Json(json!({ "items": c.list_trash() })))
    })
    .await
}

/// Empty the trash, or, with `days`, remove only what was deleted longer ago than that.
async fn trash_empty(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| {
        let days = b.get("days").and_then(|d| d.as_f64().or_else(|| d.as_str().and_then(|s| s.parse().ok()))).unwrap_or(0.0);
        let before = if days > 0.0 { util::now_ms() as f64 - days * 86_400_000.0 } else { f64::INFINITY };
        let names: Vec<String> = c.list_trash().iter().filter(|i| (i["deleted"].as_i64().unwrap_or(0) as f64) < before).map(|i| i["file"].as_str().unwrap_or("").to_string()).collect();
        c.remove_trash(&names)?;
        Ok(Json(json!({ "items": c.list_trash() })))
    })
    .await
}

async fn folder_create(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| c.create_folder(b.get("path")).map(Json)).await
}

async fn folder_rename(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| c.rename_folder(b.get("from"), b.get("to")).map(Json)).await
}

async fn folder_delete(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| c.delete_folder(b.get("path")).map(Json)).await
}

async fn attachment(State(app): Shared, Query(q): Query<HashMap<String, String>>, data: Bytes) -> JsonRes {
    use once_cell::sync::Lazy;
    use regex::Regex;
    static NOT_SAFE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^\p{L}\p{N}_-]+").unwrap());
    static EDGES: Lazy<Regex> = Lazy::new(|| Regex::new(r"^-+|-+$").unwrap());
    let given = q.get("name").cloned().unwrap_or_else(|| "file".into());
    let original = util::basename(&given).to_string();
    let ext: String = util::extname(&original).to_lowercase().chars().filter(|c| *c == '.' || c.is_ascii_lowercase() || c.is_ascii_digit()).collect();
    let stem = util::basename_without(&original, util::extname(&original));
    let base = util::slice16(&EDGES.replace_all(&NOT_SAFE.replace_all(stem, "-"), ""), 80);
    let base = if base.is_empty() { "file".to_string() } else { base };
    let keep = q.get("keep").map(|k| k == "1").unwrap_or(false);
    with(&app, move |c| {
        let folder = c.attachments();
        std::fs::create_dir_all(c.abs(&folder)?)?;
        let mut name = format!("{}-{}{}", base, util::random_hex(3), ext);
        // A name chosen for the file (note title and time) is kept as it is, with a number added only if it is taken.
        if keep {
            let mut i = 1;
            loop {
                name = if i == 1 { format!("{}{}", base, ext) } else { format!("{}-{}{}", base, i, ext) };
                if !c.abs(&format!("{}/{}", folder, name))?.exists() {
                    break;
                }
                i += 1;
            }
        }
        std::fs::write(c.abs(&format!("{}/{}", folder, name))?, &data)?;
        Ok(Json(json!({ "path": format!("{}/{}", folder, name).replace(' ', "%20"), "name": original })))
    })
    .await
}

/// Fetch a page title for research notes.
async fn unfurl(State(app): Shared, Query(q): Query<HashMap<String, String>>) -> JsonRes {
    use once_cell::sync::Lazy;
    use regex::Regex;
    let url = reqwest::Url::parse(q.get("url").map(|s| s.as_str()).unwrap_or("")).map_err(|_| HttpError::new(400, "Invalid URL"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(HttpError::new(400, "Invalid URL"));
    }
    let fetched = async {
        let r = app.client.get(url).timeout(Duration::from_secs(6)).header("user-agent", "Mozilla/5.0 (Margin notes)").send().await.ok()?;
        r.text().await.ok()
    }
    .await;
    let Some(html) = fetched else { return Ok(Json(json!({ "title": "", "description": "" }))) };
    let html = util::slice16(&html, 300_000);
    static OG_TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']"#).unwrap());
    static TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<title[^>]*>([^<]*)</title>").unwrap());
    static DESC: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']"#).unwrap());
    static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    let pick = |re: &Regex| re.captures(&html).map(|c| WS.replace_all(&c[1], " ").trim().to_string()).unwrap_or_default();
    let decode = |s: String| s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#039;", "'").replace("&#39;", "'").replace("&apos;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ");
    let title = {
        let t = pick(&OG_TITLE);
        if t.is_empty() {
            pick(&TITLE)
        } else {
            t
        }
    };
    Ok(Json(json!({ "title": decode(title), "description": decode(pick(&DESC)) })))
}

async fn put_config(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| c.put_config(&b).map(Json)).await
}

/// Copy an Obsidian vault into this one. The Obsidian folder is only read.
async fn import_obsidian(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| {
        let given = b.get("source").map(core::js_string_or_empty).unwrap_or_default().trim().to_string();
        if given.is_empty() {
            return Err(HttpError::new(400, "Choose the Obsidian folder to import"));
        }
        let home = dirs::home_dir().unwrap_or_default().to_string_lossy().to_string();
        let expanded = if given == "~" { home } else if let Some(rest) = given.strip_prefix("~/") { format!("{}/{}", home, rest) } else { given };
        let source = resolve(Path::new(&expanded));
        if !source.is_dir() {
            return Err(HttpError::new(400, format!("Could not find a folder at {}", source.display())));
        }
        if source == c.vault || source.starts_with(&c.vault) || c.vault.starts_with(&source) {
            return Err(HttpError::new(400, "Choose a folder that is separate from your Margin notes folder"));
        }
        c.scan()?;
        let dest = util::sanitize_folder(&b.get("dest").map(core::js_string_or_empty).unwrap_or_default());
        let mut result = obsidian::import(c, &source, &dest)?;
        c.scan()?;
        let o = result.as_object_mut().unwrap();
        o.insert("notes".into(), json!(c.public_notes()));
        o.insert("folders".into(), json!(c.folders));
        Ok(Json(result))
    })
    .await
}

/// The notes on screen, checked against their files: the ones changed on disk since the page got them come back.
async fn check_versions(State(app): Shared, b: Bytes) -> JsonRes {
    let b = body(&b)?;
    with(&app, move |c| {
        let want = b.get("versions").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        Ok(Json(c.changed_since(&want)))
    })
    .await
}

async fn themes_examples(State(app): Shared) -> Json<Value> {
    Json(app.themes.get_examples())
}
async fn themes_list(State(app): Shared) -> Json<Value> {
    Json(app.themes.list())
}
async fn themes_bear(State(app): Shared) -> JsonRes {
    Ok(Json(app.themes.bear()?))
}
async fn themes_add(State(app): Shared, b: Bytes) -> JsonRes {
    Ok(Json(app.themes.add(&body(&b)?)?))
}
async fn themes_remove(State(app): Shared, UrlPath(name): UrlPath<String>) -> JsonRes {
    Ok(Json(app.themes.remove(&name)?))
}

async fn api_missing() -> HttpError {
    HttpError::new(404, "Not found")
}

/// The notes folder's own files (pictures, attachments). Hidden files are not served.
async fn files(State(app): Shared, req: Request) -> Response {
    let raw = req.uri().path().strip_prefix("/files").unwrap_or("");
    let Ok(decoded) = urlencoding::decode(raw) else { return StatusCode::BAD_REQUEST.into_response() };
    let mut file = app.vault.clone();
    for part in decoded.split('/') {
        if part.is_empty() {
            continue;
        }
        if part.starts_with('.') {
            return StatusCode::NOT_FOUND.into_response();
        }
        file.push(part);
    }
    if !file.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    match tower_http::services::ServeFile::new(&file).oneshot(req).await {
        Ok(r) => r.into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The guides (Help menu). The HTML pages are self-contained, so nothing else in docs/ is served.
async fn docs(UrlPath(page): UrlPath<String>) -> Response {
    let ok = page.strip_suffix(".html").is_some_and(|p| !p.is_empty() && p.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-'));
    match ok.then(|| Docs::get(&page)).flatten() {
        Some(f) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], f.data.into_owned()).into_response(),
        None => (StatusCode::NOT_FOUND, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], "Guide not found. Run `npm run docs`.").into_response(),
    }
}

/// The app itself: its built files, and index.html for any other address (the page does its own routing).
async fn page(State(app): Shared, method: Method, uri: Uri) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let decoded = urlencoding::decode(path).map(|p| p.to_string()).unwrap_or_else(|_| path.to_string());
    let (file, name) = match Dist::get(&decoded) {
        Some(f) => (f, decoded),
        None => match Dist::get("index.html") {
            Some(f) => (f, "index.html".to_string()),
            None => return (StatusCode::NOT_FOUND, "No build found. Run `npm run build` first.").into_response(),
        },
    };
    let mime = mime_guess::from_path(&name).first_or_octet_stream();
    let mut r = Response::new(Body::from(file.data.into_owned()));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_str(mime.as_ref()).unwrap());
    // Built files carry a hash in their names, so they can be kept; index.html is checked every time.
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    if name == "index.html" {
        let remote = with(&app, |c| Ok(c.remote_content())).await.unwrap_or(false);
        if let Ok(v) = HeaderValue::from_str(&content_policy(remote)) {
            r.headers_mut().insert(header::CONTENT_SECURITY_POLICY, v);
        }
    }
    r
}

fn router(app: Arc<App>, api_only: bool) -> Router {
    let api = Router::new()
        .route("/state", get(state))
        .route("/notes", post(create_note))
        .route("/notes/:id", axum::routing::put(update_note).delete(delete_note))
        .route("/notes/:id/fresh", get(fresh))
        .route("/notes/:id/versions", get(versions))
        .route("/notes/:id/versions/:ts", get(version))
        .route("/trash", get(trash_list))
        .route("/trash/empty", post(trash_empty))
        .route("/trash/:file", get(trash_read).delete(trash_delete))
        .route("/trash/:file/restore", post(trash_restore))
        .route("/folders", post(folder_create).patch(folder_rename).delete(folder_delete))
        .route("/unfurl", get(unfurl))
        .route("/config", axum::routing::put(put_config))
        .route("/import/obsidian", post(import_obsidian))
        .route("/versions", post(check_versions))
        .route("/themes/examples", get(themes_examples))
        .route("/themes/bear", get(themes_bear))
        .route("/themes", get(themes_list).post(themes_add))
        .route("/themes/:name", axum::routing::delete(themes_remove))
        .layer(DefaultBodyLimit::max(25 * 1024 * 1024))
        .route("/attachments", post(attachment).layer(DefaultBodyLimit::max(200 * 1024 * 1024)))
        .fallback(api_missing);
    let r = Router::new()
        .nest("/api", api)
        .route("/files", get(files))
        .route("/files/*rest", get(files))
        .route("/docs/:page", get(docs));
    let r = if api_only { r } else { r.fallback(page) };
    // MARGIN_LOG_REQUESTS=1 prints each request, for finding out what a page asked for.
    let r = if std::env::var("MARGIN_LOG_REQUESTS").is_ok() {
        r.layer(axum::middleware::from_fn(|req: Request, next: axum::middleware::Next| async move {
            let line = format!("{} {}", req.method(), req.uri());
            let res = next.run(req).await;
            eprintln!("{} → {}", line, res.status().as_u16());
            res
        }))
    } else {
        r
    };
    r.layer(axum::middleware::from_fn(guard)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_only_this_computer_and_its_own_page() {
        let own = Some("127.0.0.1:43117");
        // Margin's page, a program, and the address opened by hand.
        assert!(may_ask("/api/state", own, None, Some("same-origin")));
        assert!(may_ask("/api/notes", own, Some("http://127.0.0.1:43117"), Some("same-origin")));
        assert!(may_ask("/api/notes", Some("localhost:4321"), Some("http://localhost:4321"), None));
        assert!(may_ask("/api/state", own, None, None));
        assert!(may_ask("/api/state", own, None, Some("none")));
        assert!(may_ask("/files/a.png", Some("[::1]:4477"), None, None));
        // Another page in the browser: another site, another port here, a sandboxed frame, a picture or a link.
        assert!(!may_ask("/api/notes", own, Some("https://example.com"), Some("cross-site")));
        assert!(!may_ask("/api/notes", own, Some("http://localhost:3000"), Some("same-site")));
        assert!(!may_ask("/api/notes", own, Some("http://127.0.0.1:3000"), None));
        assert!(!may_ask("/api/notes", own, Some("null"), None));
        assert!(!may_ask("/api/unfurl", own, None, Some("cross-site")));
        assert!(!may_ask("/files/a.png", own, None, Some("cross-site")));
        // A name that only points here, and no name at all.
        assert!(!may_ask("/api/state", Some("evil.example:43117"), None, None));
        assert!(!may_ask("/", Some("evil.example"), None, None));
        assert!(!may_ask("/api/state", Some("127.0.0.1.evil.example"), None, None));
        assert!(!may_ask("/api/state", None, None, None));
        // The page and the guides open from a link elsewhere.
        assert!(may_ask("/", own, None, Some("cross-site")));
        assert!(may_ask("/docs/user-guide.html", own, None, Some("cross-site")));
    }

    #[test]
    fn the_page_loads_nothing_from_the_web_unless_allowed() {
        let strict = content_policy(false);
        assert!(strict.contains("script-src 'self';"), "no inline scripts");
        assert!(strict.contains("img-src 'self' data: blob:;"));
        assert!(strict.contains("frame-src 'self' blob:;"));
        assert!(strict.contains("connect-src 'self' ipc: http://ipc.localhost;"));
        let open = content_policy(true);
        assert!(open.contains("img-src 'self' data: blob: https: http:;"));
        assert!(open.contains("connect-src 'self' ipc: http://ipc.localhost;"));
    }
}

/// A running server.
pub struct Running {
    pub addr: SocketAddr,
    pub vault: PathBuf,
}

/// Get the notes folder ready (old copies moved, notes read, starter notes on first run), then start serving on
/// 127.0.0.1. Resolves once the server accepts connections; it runs until the program ends.
pub async fn start(opts: Options) -> std::io::Result<Running> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", opts.port)).await?;
    let vault = resolve(&opts.vault);
    let data = resolve(&opts.data);
    let mut core = Core::new(vault.clone(), &data);
    let ready = tokio::task::spawn_blocking(move || -> Res<Core> {
        core.move_old_folders();
        core.rename_old_copies();
        core.scan()?;
        if core.notes.is_empty() && core.folders.is_empty() {
            core.seed()?;
        }
        Ok(core)
    })
    .await
    .map_err(std::io::Error::other)?
    .map_err(|e| std::io::Error::other(e.message))?;
    let app = Arc::new(App {
        core: Mutex::new(ready),
        themes: themes::Themes::new(&vault),
        client: reqwest::Client::new(),
        vault: vault.clone(),
    });
    // Expired scratch notes go to the trash once a minute.
    let purger = app.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        tick.tick().await;
        loop {
            tick.tick().await;
            let _ = with(&purger, |c| {
                c.purge_expired();
                Ok(())
            })
            .await;
        }
    });
    let addr = listener.local_addr()?;
    let service = router(app, opts.api_only);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, service).await {
            eprintln!("Margin's server stopped: {}", e);
        }
    });
    let _ = public_note;
    Ok(Running { addr, vault })
}
