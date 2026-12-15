use super::*;

#[test]
fn reads_inside_refuses_outside() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert!(read(root, Path::new("Cargo.toml")).unwrap().contains("[package]"));
    assert!(read(root, &root.join("src/main.rs")).is_ok());
    assert_eq!(
        inside(root, Path::new("../package.json")).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
}

#[test]
fn writes_inside_refuses_outside() {
    let root = std::env::temp_dir().join("ide-files-write");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.txt"), "").unwrap();
    write(&root, Path::new("a.txt"), "saved\r\n", None).unwrap();
    assert_eq!(read(&root, Path::new("a.txt")).unwrap(), "saved\r\n");
    assert_eq!(
        write(&root, Path::new(".."), "x", None).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
}

#[test]
fn deletes_files_inside_refuses_outside_and_folders() {
    let root = std::env::temp_dir().join("ide-files-delete");
    std::fs::create_dir_all(root.join("folder")).unwrap();
    std::fs::write(root.join("a.txt"), "").unwrap();
    delete(&root, Path::new("a.txt")).unwrap();
    assert!(!root.join("a.txt").exists());
    assert!(delete(&root, Path::new("folder")).is_err());
    assert_eq!(
        delete(&root, Path::new("..")).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
}

#[test]
fn writes_only_over_what_was_read() {
    let root = std::env::temp_dir().join("ide-files-expected");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.txt"), "changed on disk").unwrap();
    assert!(write(&root, Path::new("a.txt"), "mine", Some("as read")).is_err());
    assert_eq!(read(&root, Path::new("a.txt")).unwrap(), "changed on disk");
    write(&root, Path::new("a.txt"), "mine", Some("changed on disk")).unwrap();
    assert_eq!(read(&root, Path::new("a.txt")).unwrap(), "mine");
}

#[test]
fn write_waits_for_the_lock_then_compares_what_the_holder_left() {
    let root = std::env::temp_dir().join("ide-files-locked");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.txt"), "as read").unwrap();
    let mut holder = std::fs::OpenOptions::new()
        .write(true)
        .open(root.join("a.txt"))
        .unwrap();
    holder.lock().unwrap();
    let waiting = std::thread::spawn({
        let root = root.clone();
        move || write(&root, Path::new("a.txt"), "mine", Some("as read"))
    });
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(!waiting.is_finished());
    holder.write_all(b"theirs!!").unwrap();
    drop(holder);
    assert!(waiting.join().unwrap().is_err());
    assert_eq!(read(&root, Path::new("a.txt")).unwrap(), "theirs!!");
}

#[test]
fn missing_keeps_only_paths_that_are_not_files_inside() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let paths = ["Cargo.toml", "src", "gone.rs", "../package.json"]
        .map(String::from)
        .to_vec();
    assert_eq!(missing(root, paths), ["src", "gone.rs", "../package.json"]);
}

#[test]
fn searched_folders_are_ignore_lines_the_file_kept_out_of_git() {
    let root = std::env::temp_dir().join("ide-files-searched");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join(".git/info")).unwrap();
    std::fs::create_dir_all(root.join(".tasks")).unwrap();
    std::fs::create_dir_all(root.join(".plans")).unwrap();
    set_searched(&root, ".tasks", true).unwrap();
    set_searched(&root, ".plans", true).unwrap();
    set_searched(&root, ".tasks", false).unwrap();
    assert_eq!(searched(&root), [".plans"]);
    assert_eq!(
        std::fs::read_to_string(root.join(".git/info/exclude")).unwrap(),
        "\n/.ignore\n"
    );
    assert!(set_searched(&root, "gone", true).is_err());
    assert!(set_searched(&root, ".tasks/\n*", true).is_err());
}

#[test]
fn lists_folders_first_inside_refuses_outside() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let entries = list(root, Path::new("")).unwrap();
    let first_file = entries.iter().position(|(_, folder, _)| !folder).unwrap();
    assert!(
        entries[..first_file]
            .iter()
            .any(|(name, folder, _)| name == "src" && *folder)
    );
    assert!(entries[first_file..].iter().all(|(_, folder, _)| !folder));
    let (_, _, modified) = entries.iter().find(|(name, _, _)| name == "Cargo.toml").unwrap();
    assert!(*modified > 0);
    assert_eq!(
        list(root, Path::new("..")).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
}
