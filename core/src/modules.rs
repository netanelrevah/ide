// The modules of a checkout's workspaces (`go.work`, uv) and which are active: the ones its searches and language servers
// work on. The selection, one for a project and its worktrees, and the files made from it, each checkout's own, are in the
// app data, never in the checkout. A module at the checkout's root or outside it is always active, and not listed.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Go,
    Python,
}

/// A workspace's modules, as folders relative to the checkout, "/"-separated.
#[derive(Debug, PartialEq, Serialize)]
pub struct Workspace {
    pub kind: Kind,
    pub active: Vec<String>,
    pub inactive: Vec<String>,
    /// The inactive ones that the active ones require, directly or not.
    pub required: Vec<String>,
}

/// The folders a search leaves out.
pub struct Inactive {
    /// A gitignore-like file with `patterns`.
    pub file: PathBuf,
    pub patterns: Vec<String>,
}

/// A kind without an entry has every module active.
type Selection = HashMap<Kind, BTreeSet<String>>;

/// By project, which its worktrees share.
type Selections = BTreeMap<String, Selection>;

pub struct Modules {
    folder: PathBuf,
    writing: Mutex<()>,
}

impl Modules {
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            writing: Mutex::default(),
        }
    }

    pub fn workspaces(&self, checkout: &Checkout) -> Result<Vec<Workspace>, String> {
        let selection = checkout.find_selection(&self.load()?);
        Ok([Kind::Go, Kind::Python]
            .into_iter()
            .filter_map(|kind| {
                let folders = checkout.find_modules(kind);
                let active = selection.get(&kind);
                let (active, inactive): (Vec<_>, Vec<_>) = folders
                    .into_iter()
                    .partition(|folder| active.is_none_or(|active| active.contains(folder)));
                (!active.is_empty() || !inactive.is_empty()).then(|| Workspace {
                    kind,
                    required: match kind {
                        Kind::Go if !inactive.is_empty() => checkout.find_required(&inactive),
                        _ => Vec::new(),
                    },
                    active,
                    inactive,
                })
            })
            .collect())
    }

    /// Makes `folders` the active modules of `kind` in every checkout of the project; none: all, those added to the
    /// workspace later too. The project's modules that `checkout`'s branch doesn't have stay as they were.
    pub fn set_active(&self, checkout: &Checkout, kind: Kind, folders: Option<Vec<String>>) -> Result<(), String> {
        let _writing = self.writing.lock().unwrap();
        let mut selections = self.load()?;
        let mut selection = checkout.find_selection(&selections);
        let project = checkout.find_project();
        let modules = checkout.find_modules(kind);
        let active: Option<BTreeSet<String>> =
            folders.map(|folders| folders.into_iter().filter(|folder| modules.contains(folder)).collect());
        match active {
            Some(mut active) if active.len() < modules.len() => {
                let before = selection.remove(&kind).unwrap_or_else(|| project.find_modules(kind));
                active.extend(before.difference(&modules).cloned());
                selection.insert(kind, active)
            }
            _ => selection.remove(&kind),
        };
        selections.insert(project.make_key(), selection);
        let text = serde_json::to_string_pretty(&selections).map_err(|e| e.to_string())?;
        let new = self.folder.join("selections.json.new");
        std::fs::create_dir_all(&self.folder)
            .and_then(|()| std::fs::write(&new, text))
            .and_then(|()| std::fs::rename(&new, self.selections_file()))
            .map_err(|e| format!("{}: {e}", self.selections_file().display()))
    }

    /// What a search of `checkout` leaves out; none when every module is active.
    pub fn inactive(&self, checkout: &Checkout) -> Result<Option<Inactive>, String> {
        if checkout.find_selection(&self.load()?).is_empty() {
            return Ok(None);
        }
        let patterns: Vec<String> = inactive_folders(&self.workspaces(checkout)?)
            .iter()
            .map(|folder| format!("/{}/", escape_pattern(folder)))
            .collect();
        if patterns.is_empty() {
            return Ok(None);
        }
        let file = self.write_generated(checkout, "inactive.ignore", &(patterns.join("\n") + "\n"))?;
        Ok(Some(Inactive { file, patterns }))
    }

    /// The `go.work` gopls gets in place of the checkout's; none when every Go module is active.
    pub fn go_work(&self, checkout: &Checkout) -> Result<Option<PathBuf>, String> {
        let Some(active) = checkout.find_selection(&self.load()?).remove(&Kind::Go) else {
            return Ok(None);
        };
        let Ok(text) = std::fs::read_to_string(checkout.root.join("go.work")) else {
            return Ok(None);
        };
        let file = self.write_generated(checkout, "go.work", &checkout.build_go_work(&text, &active))?;
        let sums = std::fs::read_to_string(checkout.root.join("go.work.sum")).unwrap_or_default();
        self.write_generated(checkout, "go.work.sum", &sums)?;
        Ok(Some(file))
    }

    /// ty's `initializationOptions` with the inactive modules excluded, beside what `options` and the project exclude.
    pub fn ty_options(&self, checkout: &Checkout, options: Option<Value>) -> Result<Option<Value>, String> {
        let mut workspaces = self.workspaces(checkout)?;
        workspaces.retain(|workspace| workspace.kind == Kind::Python);
        let folders = inactive_folders(&workspaces);
        if folders.is_empty() {
            return Ok(options);
        }
        let mut options = options.filter(Value::is_object).unwrap_or_else(|| json!({}));
        let mut source = &mut options;
        for name in ["configuration", "src"] {
            source = &mut source[name];
            if !source.is_object() {
                *source = json!({});
            }
        }
        let exclude = &mut source["exclude"];
        if !exclude.is_array() {
            *exclude = json!([]);
        }
        if let Some(exclude) = exclude.as_array_mut() {
            exclude.extend(folders.into_iter().map(Value::from));
        }
        Ok(Some(options))
    }

    fn selections_file(&self) -> PathBuf {
        self.folder.join("selections.json")
    }

    /// A worktree once had its own selection: it becomes its project's, where that has none.
    fn load(&self) -> Result<Selections, String> {
        let file = self.selections_file();
        let saved: Selections = match std::fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{}: {e}", file.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Selections::new(),
            Err(e) => return Err(format!("{}: {e}", file.display())),
        };
        let with_project = saved.into_iter().map(|(checkout, selection)| {
            let project = Checkout::new(&checkout).find_project().make_key();
            (project, checkout, selection)
        });
        let (mut selections, worktrees): (Vec<_>, Vec<_>) =
            with_project.partition(|(project, checkout, _)| project == checkout);
        selections.extend(worktrees);
        let mut by_project = Selections::new();
        for (project, _, selection) in selections {
            by_project.entry(project).or_insert(selection);
        }
        Ok(by_project)
    }

    /// Writes only what changed: a running search may be reading it.
    fn write_generated(&self, checkout: &Checkout, name: &str, text: &str) -> Result<PathBuf, String> {
        let mut hasher = DefaultHasher::new();
        checkout.make_key().hash(&mut hasher);
        let folder = self.folder.join(format!("{:016x}", hasher.finish()));
        let file = folder.join(name);
        if std::fs::read_to_string(&file).is_ok_and(|written| written == text) {
            return Ok(file);
        }
        std::fs::create_dir_all(&folder)
            .and_then(|()| std::fs::write(&file, text))
            .map_err(|e| format!("{}: {e}", file.display()))?;
        Ok(file)
    }
}

/// A project's folder or one of its worktrees, as its files say.
pub struct Checkout {
    root: PathBuf,
}

impl Checkout {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    fn find_selection(&self, selections: &Selections) -> Selection {
        selections
            .get(&self.find_project().make_key())
            .cloned()
            .unwrap_or_default()
    }

    fn make_key(&self) -> String {
        std::fs::canonicalize(&self.root)
            .unwrap_or_else(|_| self.root.clone())
            .to_string_lossy()
            .into_owned()
    }

    /// What a worktree shares with the others: its main checkout, or its bare repository; any other checkout is its
    /// own. A worktree's `.git` is a file: `gitdir: <main checkout>/.git/worktrees/<name>`.
    fn find_project(&self) -> Self {
        let shared = || -> Option<PathBuf> {
            let text = std::fs::read_to_string(self.root.join(".git")).ok()?;
            let folder = self.root.join(text.strip_prefix("gitdir:")?.trim());
            let worktrees = folder.parent().filter(|parent| parent.ends_with("worktrees"))?;
            let repository = worktrees.parent()?;
            let project = if repository.ends_with(".git") {
                repository.parent()?
            } else {
                repository
            };
            Some(project.into())
        };
        Self::new(shared().unwrap_or_else(|| self.root.clone()))
    }

    fn find_modules(&self, kind: Kind) -> BTreeSet<String> {
        match kind {
            Kind::Go => self
                .read_go_work_uses()
                .iter()
                .filter_map(|folder| folder_inside(folder))
                .collect(),
            Kind::Python => self.find_uv_members(),
        }
    }

    fn find_uv_members(&self) -> BTreeSet<String> {
        let workspace = || -> Option<toml::Value> {
            let text = std::fs::read_to_string(self.root.join("pyproject.toml")).ok()?;
            let manifest: toml::Table = text.parse().ok()?;
            Some(manifest.get("tool")?.get("uv")?.get("workspace")?.clone())
        };
        let Some(workspace) = workspace() else {
            return BTreeSet::new();
        };
        let globs = |name: &str| -> Vec<&str> {
            let globs = workspace.get(name).and_then(toml::Value::as_array);
            globs.into_iter().flatten().filter_map(toml::Value::as_str).collect()
        };
        let excluded: Vec<glob::Pattern> = globs("exclude")
            .into_iter()
            .filter_map(|pattern| glob::Pattern::new(pattern).ok())
            .collect();
        let options = glob::MatchOptions {
            require_literal_separator: true,
            ..Default::default()
        };
        let root = glob::Pattern::escape(&self.root.to_string_lossy());
        globs("members")
            .into_iter()
            .filter_map(|pattern| glob::glob_with(&format!("{root}/{pattern}"), options).ok())
            .flatten()
            .flatten()
            .filter(|folder| folder.join("pyproject.toml").is_file())
            .filter_map(|folder| folder_inside(folder.strip_prefix(&self.root).ok()?.to_str()?))
            .filter(|folder| !excluded.iter().any(|pattern| pattern.matches_with(folder, options)))
            .collect()
    }

    fn read_go_work_uses(&self) -> Vec<String> {
        let text = std::fs::read_to_string(self.root.join("go.work")).unwrap_or_default();
        let directives = read_directives(&text).into_iter();
        directives
            .filter(|directive| directive[0] == "use" && directive.len() > 1)
            .map(|mut directive| directive.swap_remove(1))
            .collect()
    }

    fn find_required(&self, inactive: &[String]) -> Vec<String> {
        let modules: HashMap<String, (Option<String>, GoModule)> = self
            .read_go_work_uses()
            .into_iter()
            .filter_map(|folder| {
                let module = read_go_module(&self.root.join(&folder))?;
                Some((module.name.clone(), (folder_inside(&folder), module)))
            })
            .collect();
        let is_inactive = |folder: &Option<String>| folder.as_ref().is_some_and(|folder| inactive.contains(folder));
        let mut waiting: Vec<&GoModule> = modules
            .values()
            .filter(|(folder, _)| !is_inactive(folder))
            .map(|(_, module)| module)
            .collect();
        let mut required = BTreeSet::new();
        while let Some(module) = waiting.pop() {
            let requires = module.directives.iter().filter(|directive| directive[0] == "require");
            for (folder, module) in requires.filter_map(|directive| modules.get(directive.get(1)?)) {
                if let Some(folder) = folder.as_ref().filter(|folder| inactive.contains(folder))
                    && required.insert(folder.clone())
                {
                    waiting.push(module);
                }
            }
        }
        required.into_iter().collect()
    }

    /// `text`, the checkout's `go.work`, for a file elsewhere: `use` only of the active modules, the others replaced by
    /// their folders, so an import of one resolves without gopls loading it as the workspace's.
    fn build_go_work(&self, text: &str, active: &BTreeSet<String>) -> String {
        let mut lines = Vec::new();
        let mut inactive = Vec::new();
        let mut names = HashSet::new();
        let mut replaced = HashSet::new();
        for directive in read_directives(text) {
            match directive[0].as_str() {
                "use" => {
                    let Some(used) = directive.get(1) else { continue };
                    let folder = self.root.join(used);
                    let module = read_go_module(&folder);
                    names.extend(module.as_ref().map(|module| module.name.clone()));
                    match module {
                        Some(module) if folder_inside(used).is_some_and(|used| !active.contains(&used)) => {
                            inactive.push((folder, module))
                        }
                        _ => lines.push(format!("use {}", quote_path(&folder))),
                    }
                }
                "replace" => {
                    let (line, target) = build_replace(&self.root, &directive);
                    lines.push(line);
                    replaced.insert(target);
                }
                _ => lines.push(directive.join(" ")),
            }
        }
        for (folder, module) in &inactive {
            lines.push(format!("replace {} => {}", module.name, quote_path(folder)));
            for directive in &module.directives {
                if directive[0] == "replace" && directive.get(1).is_some_and(|name| !names.contains(name)) {
                    let (line, target) = build_replace(folder, directive);
                    if replaced.insert(target) {
                        lines.push(line);
                    }
                }
            }
        }
        lines.join("\n") + "\n"
    }
}

/// The inactive modules, less those with an active one inside: a tool never enters an excluded folder.
fn inactive_folders(workspaces: &[Workspace]) -> BTreeSet<String> {
    let active: Vec<&String> = workspaces.iter().flat_map(|workspace| &workspace.active).collect();
    let holds_active = |folder: &String| {
        active.iter().any(|active| {
            active
                .strip_prefix(folder.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
    };
    let inactive = workspaces.iter().flat_map(|workspace| &workspace.inactive);
    inactive.filter(|folder| !holds_active(folder)).cloned().collect()
}

/// `path` as a literal in a gitignore-like pattern.
pub fn escape_pattern(path: &str) -> String {
    path.chars()
        .flat_map(|c| "\\*?[]{}".contains(c).then_some('\\').into_iter().chain([c]))
        .collect()
}

/// `./services/api/` → `services/api`; none for the checkout itself and for a folder outside it.
fn folder_inside(folder: &str) -> Option<String> {
    let mut names = Vec::new();
    for component in Path::new(folder).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(name) => names.push(name.to_str()?),
            _ => return None,
        }
    }
    (!names.is_empty()).then(|| names.join("/"))
}

/// The directives of a `go.work` or `go.mod`, each its words, unquoted; one per line of a `use ( … )` block.
fn read_directives(text: &str) -> Vec<Vec<String>> {
    let mut directives = Vec::new();
    let mut block: Option<String> = None;
    for line in text.lines() {
        let mut words = read_words(line);
        match (words.last().map(String::as_str), &block) {
            (None, _) => {}
            (Some(")"), _) => block = None,
            (Some("("), _) => block = Some(words.swap_remove(0)),
            (_, Some(name)) => directives.push([vec![name.clone()], words].concat()),
            (_, None) => directives.push(words),
        }
    }
    directives
}

fn read_words(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut rest = line.trim_start();
    while !rest.is_empty() && !rest.starts_with("//") {
        let quote = rest.chars().next().filter(|c| ['"', '`'].contains(c));
        let (word, after) = match quote {
            Some(quote) => rest[1..].split_once(quote).unwrap_or((&rest[1..], "")),
            None => {
                let end = [rest.find(char::is_whitespace), rest.find("//")]
                    .into_iter()
                    .flatten()
                    .min();
                rest.split_at(end.unwrap_or(rest.len()))
            }
        };
        words.push(word.to_string());
        rest = after.trim_start();
    }
    words
}

struct GoModule {
    name: String,
    directives: Vec<Vec<String>>,
}

fn read_go_module(folder: &Path) -> Option<GoModule> {
    let directives = read_directives(&std::fs::read_to_string(folder.join("go.mod")).ok()?);
    let name = directives
        .iter()
        .find(|directive| directive[0] == "module")?
        .get(1)?
        .clone();
    Some(GoModule { name, directives })
}

/// A `replace` of a file in `folder` for a file elsewhere, and what it replaces: a module, or one version of it.
fn build_replace(folder: &Path, directive: &[String]) -> (String, String) {
    let arrow = directive
        .iter()
        .position(|word| word == "=>")
        .unwrap_or(directive.len());
    let target = directive[1..arrow].join(" ");
    let line = match &directive[(arrow + 1).min(directive.len())..] {
        [path] => format!("replace {target} => {}", quote_path(&folder.join(path))),
        module => format!("replace {target} => {}", module.join(" ")),
    };
    (line, target)
}

/// Go compares an absolute `use` with a module's folder as text: the system's separators, and no `..`.
fn quote_path(path: &Path) -> String {
    let mut cleaned = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => drop(cleaned.pop()),
            component => cleaned.push(component),
        }
    }
    format!("{:?}", cleaned.to_string_lossy())
}

#[cfg(test)]
#[path = "modules_tests.rs"]
mod tests;
