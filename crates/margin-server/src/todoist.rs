//! Todoist → Margin: tasks captured in Todoist (on the phone, say) are brought into Margin's Inbox. This side talks
//! to Todoist with the person's API token; the page (src/todoist.ts) writes the tasks into the Inbox note and then
//! asks for them to be closed in Todoist, so each task is moved, never copied twice.
//!
//! The settings, token included, are kept in this computer's own folder (todoist.json beside the version history),
//! never in the notes folder, which may be synced. The token is never sent back to the page.
use crate::core::{pretty_json, HttpError, Res};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;

fn api() -> String {
    // MARGIN_TODOIST_API points at a stand-in server for testing; it is not set in normal use.
    std::env::var("MARGIN_TODOIST_API").unwrap_or_else(|_| "https://api.todoist.com/api/v1".into())
}

#[derive(Clone)]
pub struct Todoist {
    file: PathBuf,
    client: reqwest::Client,
}

#[derive(Clone)]
struct Settings {
    all: Map<String, Value>,
}

impl Settings {
    fn text(&self, k: &str) -> String {
        self.all.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string()
    }
    fn enabled(&self) -> bool {
        crate::util::truthy(self.all.get("enabled"))
    }
    fn visible(&self) -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("enabled".into(), json!(self.enabled()));
        m.insert("project".into(), json!(self.text("project")));
        m.insert("label".into(), json!(self.text("label")));
        m.insert("connected".into(), json!(!self.text("token").is_empty()));
        m
    }
}

impl Todoist {
    pub fn new(data_dir: &std::path::Path) -> Todoist {
        Todoist { file: data_dir.join("todoist.json"), client: reqwest::Client::new() }
    }

    fn read(&self) -> Settings {
        let mut all = Map::new();
        all.insert("enabled".into(), json!(false));
        all.insert("project".into(), json!("Margin"));
        all.insert("label".into(), json!(""));
        all.insert("token".into(), json!(""));
        if let Some(Value::Object(o)) = std::fs::read_to_string(&self.file).ok().and_then(|t| serde_json::from_str(&t).ok()) {
            for (k, v) in o {
                all.insert(k, v);
            }
        }
        Settings { all }
    }

    fn write(&self, s: &Settings) -> Res<()> {
        if let Some(d) = self.file.parent() {
            std::fs::create_dir_all(d)?;
        }
        std::fs::write(&self.file, pretty_json(&Value::Object(s.all.clone()), b"  "))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.file, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    /// One request to Todoist. Errors say what went wrong in words a person can act on.
    async fn call(&self, token: &str, method: reqwest::Method, route: &str, query: &[(&str, String)]) -> Res<Value> {
        let mut url = reqwest::Url::parse(&format!("{}{}", api(), route)).map_err(|e| HttpError::new(500, e.to_string()))?;
        for (k, v) in query {
            if !v.is_empty() {
                url.query_pairs_mut().append_pair(k, v);
            }
        }
        let r = self
            .client
            .request(method, url)
            .header("authorization", format!("Bearer {}", token))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| HttpError::new(502, "Could not reach Todoist. Check the internet connection."))?;
        let status = r.status().as_u16();
        if status == 401 || status == 403 {
            return Err(HttpError::new(400, "Todoist did not accept the token. Copy it again from Todoist → Settings → Integrations → Developer."));
        }
        if !r.status().is_success() {
            return Err(HttpError::new(502, format!("Todoist answered {}.", status)));
        }
        if status == 204 {
            return Ok(Value::Null);
        }
        Ok(r.json::<Value>().await.unwrap_or(Value::Null))
    }

    /// Every page of a list from Todoist.
    async fn all(&self, token: &str, route: &str, query: &[(&str, String)]) -> Res<Vec<Value>> {
        let mut out = Vec::new();
        let mut cursor = String::new();
        for _ in 0..50 {
            let mut q: Vec<(&str, String)> = query.to_vec();
            q.push(("limit", "200".into()));
            q.push(("cursor", cursor.clone()));
            let page = self.call(token, reqwest::Method::GET, route, &q).await?;
            if let Some(Value::Array(r)) = page.get("results") {
                out.extend(r.iter().cloned());
            }
            cursor = page.get("next_cursor").and_then(|c| c.as_str()).unwrap_or("").to_string();
            if cursor.is_empty() {
                break;
            }
        }
        Ok(out)
    }

    async fn find_project(&self, token: &str, name: &str) -> Res<Option<Value>> {
        if name.trim().is_empty() {
            return Ok(None);
        }
        let want = name.trim().to_lowercase();
        Ok(self.all(token, "/projects", &[]).await?.into_iter().find(|p| crate::util::js_string(p.get("name").unwrap_or(&Value::Null)).trim().to_lowercase() == want))
    }

    pub fn get(&self) -> Value {
        Value::Object(self.read().visible())
    }

    /// Change the settings. A new token is checked with Todoist before it is kept; the answer says whether the
    /// project was found, so a misspelt name shows at once.
    pub async fn put(&self, b: Map<String, Value>) -> Res<Value> {
        let mut s = self.read();
        if let Some(Value::String(t)) = b.get("token") {
            let token = t.trim().to_string();
            if !token.is_empty() {
                self.call(&token, reqwest::Method::GET, "/projects", &[("limit", "1".into())]).await?;
            }
            if token.is_empty() {
                s.all.insert("enabled".into(), json!(false));
            }
            s.all.insert("token".into(), json!(token));
        }
        if let Some(Value::String(p)) = b.get("project") {
            s.all.insert("project".into(), json!(p.trim()));
        }
        if let Some(Value::String(l)) = b.get("label") {
            s.all.insert("label".into(), json!(l.trim().trim_start_matches('@')));
        }
        if let Some(Value::Bool(e)) = b.get("enabled") {
            let on = *e && !s.text("token").is_empty();
            s.all.insert("enabled".into(), json!(on));
        }
        self.write(&s)?;
        let mut out = s.visible();
        let mut found = Value::Null;
        if !s.text("token").is_empty() && !s.text("project").is_empty() {
            found = json!(matches!(self.find_project(&s.text("token"), &s.text("project")).await, Ok(Some(_))));
        }
        out.insert("projectFound".into(), found);
        Ok(Value::Object(out))
    }

    /// The open tasks waiting to come into Margin: those in the project, and those with the label. Repeating tasks
    /// are left in Todoist (closing one there only moves it to its next date), and counted so the page can say so.
    pub async fn tasks(&self) -> Res<Value> {
        let s = self.read();
        let token = s.text("token");
        if token.is_empty() {
            return Ok(json!({ "tasks": [], "repeating": 0, "projectMissing": false }));
        }
        let mut order: Vec<String> = Vec::new();
        let mut found: std::collections::HashMap<String, Value> = Default::default();
        let mut add = |t: Value, order: &mut Vec<String>| {
            let id = crate::util::js_string(t.get("id").unwrap_or(&Value::Null));
            if !found.contains_key(&id) {
                order.push(id.clone());
            }
            found.insert(id, t);
        };
        let mut project_missing = false;
        if !s.text("project").is_empty() {
            match self.find_project(&token, &s.text("project")).await? {
                Some(project) => {
                    let pid = crate::util::js_string(project.get("id").unwrap_or(&Value::Null));
                    for t in self.all(&token, "/tasks", &[("project_id", pid)]).await? {
                        add(t, &mut order);
                    }
                }
                None => project_missing = true,
            }
        }
        if !s.text("label").is_empty() {
            for t in self.all(&token, "/tasks", &[("label", s.text("label"))]).await? {
                add(t, &mut order);
            }
        }
        let tasks: Vec<Value> = order.iter().filter_map(|id| found.get(id).cloned()).filter(|t| !crate::util::truthy(t.get("checked")) && !crate::util::truthy(t.get("is_deleted"))).collect();
        let recurring = |t: &Value| crate::util::truthy(t.get("due").and_then(|d| d.get("is_recurring")));
        let skip: HashSet<String> = tasks.iter().filter(|t| recurring(t)).map(|t| crate::util::js_string(&t["id"])).collect();
        let repeating = skip.len();
        let or = |v: Option<&Value>, d: Value| match v {
            None | Some(Value::Null) => d,
            Some(x) => x.clone(),
        };
        let keep: Vec<Value> = tasks
            .iter()
            .filter(|t| {
                let parent = t.get("parent_id").map(crate::util::js_string).unwrap_or_default();
                !skip.contains(&crate::util::js_string(&t["id"])) && !skip.contains(&parent)
            })
            .map(|t| {
                json!({
                    "id": t["id"],
                    "content": or(t.get("content"), json!("")),
                    "description": or(t.get("description"), json!("")),
                    "priority": or(t.get("priority"), json!(1)),
                    "due": match t.get("due") {
                        Some(d) if !d.is_null() => json!({ "date": d.get("date"), "datetime": or(d.get("datetime"), Value::Null) }),
                        _ => Value::Null,
                    },
                    "deadline": or(t.get("deadline").and_then(|d| d.get("date")), Value::Null),
                    "labels": or(t.get("labels"), json!([])),
                    "parentId": or(t.get("parent_id"), Value::Null),
                    "order": or(t.get("child_order"), json!(0)),
                    "added": or(t.get("added_at"), json!("")),
                })
            })
            .collect();
        Ok(json!({ "tasks": keep, "repeating": repeating, "projectMissing": project_missing }))
    }

    /// Close tasks in Todoist once they are safely in a note. Each is tried on its own; the answer lists what failed.
    pub async fn close(&self, b: Map<String, Value>) -> Res<Value> {
        let s = self.read();
        let ids: Vec<String> = match b.get("ids") {
            Some(Value::Array(a)) => a.iter().map(crate::util::js_string).filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')).collect(),
            _ => vec![],
        };
        let mut closed = Vec::new();
        let mut failed = Vec::new();
        for id in ids {
            match self.call(&s.text("token"), reqwest::Method::POST, &format!("/tasks/{}/close", urlencoding::encode(&id)), &[]).await {
                Ok(_) => closed.push(id),
                Err(_) => failed.push(id),
            }
        }
        Ok(json!({ "closed": closed, "failed": failed }))
    }
}
