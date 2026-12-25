// A project's notes, which the user (the commands card) and the agents in its shells (mcp_server.rs) both edit:
// snippets, bookmarks and each Claude shell's tasks. Lists of items with ids, in one JSON file per project in the app
// data; each edit reads, changes and writes the file under one lock, so two editors never interleave.
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

pub type Item = Map<String, Value>;
type Lists = BTreeMap<String, Vec<Item>>;
type Changed = Box<dyn Fn(&str, &str) + Send + Sync>;

/// One change to a list, by item id.
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
pub enum Edit {
    Add { fields: Item, index: Option<usize> },
    Update { id: String, fields: Item },
    Move { id: String, index: usize },
    Remove { id: String },
}

pub const TASK_STATES: [&str; 3] = ["pending", "in_progress", "done"];

/// The fields a list's items take, the first one required: `snippets`, `bookmarks`, `tasks/<shell key>`.
fn read_fields(list: &str) -> Result<[&'static str; 2], String> {
    match list.split_once('/').map_or(list, |(kind, _)| kind) {
        "snippets" => Ok(["text", "title"]),
        "bookmarks" => Ok(["target", "title"]),
        "tasks" if list.len() > "tasks/".len() => Ok(["text", "state"]),
        _ => Err(format!("no list {list:?}")),
    }
}

/// `fields` holds only `list`'s fields, strings, a task's state one of TASK_STATES.
fn check_fields(list: &str, fields: &Item) -> Result<(), String> {
    let known = read_fields(list)?;
    for (name, value) in fields {
        let Some(text) = value.as_str() else {
            return Err(format!("{name} isn't a string"));
        };
        if !known.contains(&name.as_str()) {
            return Err(format!("{list} items have no {name}, only {}", known.join(" and ")));
        }
        if name == "state" && !TASK_STATES.contains(&text) {
            return Err(format!("state {text:?} isn't one of {}", TASK_STATES.join(", ")));
        }
    }
    Ok(())
}

fn find(items: &[Item], id: &str) -> Result<usize, String> {
    items
        .iter()
        .position(|item| item["id"] == id)
        .ok_or_else(|| format!("no item {id:?}: it may have been removed"))
}

fn make_id() -> Result<String, String> {
    let mut random = [0; 6];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    Ok(random.iter().map(|b| format!("{b:02x}")).collect())
}

pub struct Notes {
    folder: PathBuf,
    lock: Mutex<()>,
    /// Hears `(project, list)` after an edit.
    changed: Changed,
}

impl Notes {
    pub fn new(folder: PathBuf, changed: impl Fn(&str, &str) + Send + Sync + 'static) -> Self {
        Self {
            folder,
            lock: Mutex::default(),
            changed: Box::new(changed),
        }
    }

    fn file(&self, project: &str) -> PathBuf {
        self.folder
            .join(format!("{}.json", crate::mcp_server::hex(project.as_bytes())))
    }

    /// None yet is empty; one that doesn't parse is an error, never written over.
    fn load(&self, project: &str) -> Result<Lists, String> {
        match std::fs::read(self.file(project)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("the notes file doesn't parse: {e}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Lists::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Written whole beside it, then renamed over it: a crash leaves the old file or the new one.
    fn save(&self, project: &str, lists: &Lists) -> Result<(), String> {
        let file = self.file(project);
        let written = file.with_extension("json.new");
        std::fs::create_dir_all(&self.folder)
            .and_then(|()| std::fs::write(&written, serde_json::to_vec_pretty(lists)?))
            .and_then(|()| std::fs::rename(&written, &file))
            .map_err(|e| e.to_string())
    }

    pub fn read(&self, project: &str, list: &str) -> Result<Vec<Item>, String> {
        read_fields(list)?;
        let _locked = self.lock.lock().expect("notes lock");
        Ok(self.load(project)?.remove(list).unwrap_or_default())
    }

    /// Gives the list after the edit.
    pub fn edit(&self, project: &str, list: &str, edit: Edit) -> Result<Vec<Item>, String> {
        let required = read_fields(list)?[0];
        let locked = self.lock.lock().expect("notes lock");
        let mut lists = self.load(project)?;
        let items = lists.entry(list.into()).or_default();
        match edit {
            Edit::Add { mut fields, index } => {
                check_fields(list, &fields)?;
                if !fields.contains_key(required) {
                    return Err(format!("{list} items need a {required}"));
                }
                fields.insert("id".into(), make_id()?.into());
                items.insert(index.unwrap_or(items.len()).min(items.len()), fields);
            }
            Edit::Update { id, fields } => {
                check_fields(list, &fields)?;
                let at = find(items, &id)?;
                items[at].extend(fields);
            }
            Edit::Move { id, index } => {
                let item = items.remove(find(items, &id)?);
                items.insert(index.min(items.len()), item);
            }
            Edit::Remove { id } => {
                items.remove(find(items, &id)?);
            }
        }
        let after = items.clone();
        if after.is_empty() {
            lists.remove(list);
        }
        self.save(project, &lists)?;
        drop(locked);
        (self.changed)(project, list);
        Ok(after)
    }

    /// Drops a list whole: a closed shell's tasks.
    pub fn forget(&self, project: &str, list: &str) -> Result<(), String> {
        let _locked = self.lock.lock().expect("notes lock");
        let mut lists = self.load(project)?;
        if lists.remove(list).is_some() {
            self.save(project, &lists)?;
        }
        Ok(())
    }
}

/// A bookmark's URL the browser may open: `http(s)` only, since other schemes start programs, and one argument.
pub fn check_url(url: &str) -> Result<(), String> {
    let web = url.starts_with("https://") || url.starts_with("http://");
    (web && !url.chars().any(|c| c.is_whitespace() || c.is_control()))
        .then_some(())
        .ok_or_else(|| format!("{url:?} isn't an http(s) URL"))
}

#[cfg(test)]
#[path = "notes_tests.rs"]
mod tests;
