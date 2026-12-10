use super::*;

fn sorted(paths: &[&str]) -> Sorted {
    let root = Path::new("C:/project");
    sort(root, &paths.iter().map(|path| root.join(path)).collect::<Vec<_>>())
}

#[test]
fn sorts_folders_from_git_skips_build_output() {
    assert_eq!(
        sorted(&[
            "src/a.rs",
            "src\\b.rs",
            "README.md",
            ".git/index",
            "src-tauri/target/debug/x",
            "node_modules/a.js",
        ]),
        Sorted {
            folders: vec!["src".into(), "".into()],
            git: true,
            ignores: vec![],
        }
    );
    assert_eq!(
        sorted(&[".git/refs/heads/main"]),
        Sorted {
            git: true,
            ..Sorted::default()
        }
    );
    assert_eq!(sorted(&["target/debug/x"]), Sorted::default());
    assert_eq!(
        sort(Path::new("C:/project"), &[PathBuf::from("C:/elsewhere/a.rs")]),
        Sorted::default()
    );
}

#[test]
fn ignore_rules_change_with_a_gitignore_or_the_repository_excludes_and_config() {
    assert_eq!(sorted(&["src/.gitignore", ".gitignore"]).ignores, ["src", ""]);
    assert_eq!(sorted(&[".git/info/exclude", ".git/config"]).ignores, [""]);
    assert_eq!(
        sorted(&["node_modules/x/.gitignore", ".git/index"]).ignores,
        Vec::<String>::new()
    );
}
