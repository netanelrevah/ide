// Project detection (design §Project model): a project's kind comes from its manifests read together, so a Tauri app's
// package.json and src-tauri/Cargo.toml (desktop/Cargo.toml in a workspace, as this repo's) are one project, not two.
use std::path::Path;

#[derive(Debug, PartialEq, serde::Serialize)]
pub enum Kind {
    #[serde(rename = "Tauri app")]
    TauriApp,
    #[serde(rename = "Rust crate")]
    RustCrate,
    #[serde(rename = "Go service")]
    GoService,
    #[serde(rename = "Go workspace")]
    GoWorkspace,
    #[serde(rename = "Python CLI")]
    PythonCli,
}

/// The kind and the manifests it was detected from, and the tool configs present, relative to the root with `/`.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Project {
    pub kind: Kind,
    pub manifests: Vec<&'static str>,
    pub configs: Vec<&'static str>,
}

const CARGO: [&str; 3] = ["Cargo.toml", "src-tauri/Cargo.toml", "desktop/Cargo.toml"];
const CONFIGS: [&str; 10] = [
    "tsconfig.json",
    "biome.json",
    "biome.jsonc",
    "vite.config.ts",
    "vite.config.mts",
    "playwright.config.ts",
    "playwright.config.mts",
    ".pre-commit-config.yaml",
    "Taskfile.yml",
    "Taskfile.yaml",
];

/// `None` for a folder with no manifest this IDE knows.
pub fn detect(root: &Path) -> Option<Project> {
    let has = |manifest: &str| root.join(manifest).is_file();
    let depends_on_tauri = |manifest: &&str| {
        std::fs::read_to_string(root.join(manifest))
            .ok()
            .and_then(|text| text.parse::<toml::Table>().ok())
            .is_some_and(|cargo| cargo.get("dependencies").and_then(|d| d.get("tauri")).is_some())
    };
    let project = |kind, manifests| {
        Some(Project {
            kind,
            manifests,
            configs: CONFIGS.into_iter().filter(|c| has(c)).collect(),
        })
    };
    if has("package.json")
        && let Some(cargo) = CARGO.into_iter().find(depends_on_tauri)
    {
        return project(Kind::TauriApp, vec!["package.json", cargo]);
    }
    // A go.work before a go.mod: the workspace holds the modules, its root's own among them.
    match ["Cargo.toml", "go.work", "go.mod", "pyproject.toml"]
        .into_iter()
        .find(|m| has(m))?
    {
        "Cargo.toml" => project(Kind::RustCrate, vec!["Cargo.toml"]),
        "go.work" => project(Kind::GoWorkspace, vec!["go.work"]),
        "go.mod" => project(Kind::GoService, vec!["go.mod"]),
        manifest => project(Kind::PythonCli, vec![manifest]),
    }
}

#[cfg(test)]
#[path = "project_tests.rs"]
mod tests;
