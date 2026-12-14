use super::*;

#[test]
fn this_repo_is_a_tauri_app_and_its_rust_half_a_crate() {
    let crate_root = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert_eq!(
        detect(crate_root.parent().unwrap()),
        Some(Project {
            kind: Kind::TauriApp,
            manifests: vec!["package.json", "src-tauri/Cargo.toml"],
            configs: vec!["tsconfig.json", "biome.json", "vite.config.ts", "playwright.config.ts"],
        })
    );
    assert_eq!(detect(crate_root).map(|p| p.kind), Some(Kind::RustCrate));
}

#[test]
fn go_workspace_python_and_unknown() {
    let root = std::env::temp_dir().join("ide-project-detect");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    assert_eq!(detect(&root), None);
    std::fs::write(root.join("package.json"), "{}").unwrap();
    assert_eq!(detect(&root), None);
    std::fs::write(root.join("pyproject.toml"), "").unwrap();
    assert_eq!(detect(&root).map(|p| p.kind), Some(Kind::PythonCli));
    std::fs::write(root.join("go.mod"), "module x").unwrap();
    assert_eq!(detect(&root).map(|p| p.kind), Some(Kind::GoService));
    std::fs::write(root.join("go.work"), "go 1.24\n\nuse .").unwrap();
    assert_eq!(detect(&root).map(|p| p.kind), Some(Kind::GoWorkspace));
}
