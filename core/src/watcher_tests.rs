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
fn a_global_file_in_a_missing_folder_watches_the_nearest_existing_folder_and_its_new_child_counts() {
    let existing = std::env::temp_dir().join("ide-watcher-missing-global-folder");
    let _ = std::fs::remove_dir_all(&existing);
    std::fs::create_dir_all(&existing).unwrap();
    let file = existing.join("missing").join("deeper").join("ignore");
    let mut watched = Watched {
        windows: vec![],
        debouncer: Some(new_debouncer(Duration::from_millis(200), |_: DebounceEventResult| {}).unwrap()),
        outside_files: vec![],
        outside_folders: HashSet::new(),
        outside_repository: None,
    };
    watched.watch_folders_of(vec![file]);
    assert_eq!(watched.outside_folders, HashSet::from([existing.clone()]));
    let watchers = Watchers::default();
    watchers.0.lock().unwrap().insert("root".into(), watched);
    assert!(watchers.changed_outside("root", &[existing.join("missing")]));
    assert!(!watchers.changed_outside("root", &[existing.join("other")]));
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
