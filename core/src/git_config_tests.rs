use super::*;

#[test]
fn excludes_file_from_the_repository_config() {
    let root = std::env::temp_dir().join("ide-git-config-excludes");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let repository = Repository::new(root);
    let git = |args: &[&str]| assert!(repository.read_output(args).is_some());
    git(&["init", "--quiet"]);
    git(&["config", "core.excludesFile", "C:/rules/ignore-these"]);
    assert_eq!(
        repository.read_excludes_file(),
        Some(PathBuf::from("C:/rules/ignore-these"))
    );
}

#[test]
fn global_config_files_are_the_home_gitconfig_and_the_xdg_config() {
    let files = global_config_files();
    assert!(files[0].ends_with(".gitconfig"));
    assert!(files[1].ends_with("git/config"));
}
