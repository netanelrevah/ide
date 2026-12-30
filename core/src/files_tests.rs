use super::*;

fn open_crate() -> ProjectFiles {
    ProjectFiles::new(env!("CARGO_MANIFEST_DIR"))
}

fn open_empty(name: &str) -> ProjectFiles {
    let root = std::env::temp_dir().join(name);
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    ProjectFiles::new(root)
}

#[test]
fn reads_inside_refuses_outside() {
    let files = open_crate();
    assert!(files.read("Cargo.toml").unwrap().contains("[package]"));
    assert!(files.read(files.root.join("src/lib.rs")).is_ok());
    assert_eq!(
        files.resolve("../package.json").unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
}

#[test]
fn writes_inside_refuses_outside() {
    let files = open_empty("ide-files-write");
    std::fs::write(files.root.join("a.txt"), "").unwrap();
    files.write("a.txt", "saved\r\n", None).unwrap();
    assert_eq!(files.read("a.txt").unwrap(), "saved\r\n");
    assert_eq!(
        files.write("..", "x", None).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
}

#[test]
fn deletes_files_inside_refuses_outside_and_folders() {
    let files = open_empty("ide-files-delete");
    std::fs::create_dir(files.root.join("folder")).unwrap();
    std::fs::write(files.root.join("a.txt"), "").unwrap();
    files.delete("a.txt").unwrap();
    assert!(!files.root.join("a.txt").exists());
    assert!(files.delete("folder").is_err());
    assert_eq!(files.delete("..").unwrap_err().kind(), ErrorKind::PermissionDenied);
}

#[test]
fn creates_and_renames_inside_never_over_something() {
    let files = open_empty("ide-files-create");
    files.create("folder", true).unwrap();
    files.create("folder/a.txt", false).unwrap();
    std::fs::write(files.root.join("folder/a.txt"), "kept").unwrap();
    for (path, folder) in [("folder", true), ("folder/a.txt", false)] {
        let error = files.create(path, folder).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::AlreadyExists);
    }
    assert_eq!(
        files.create("../ide-outside.txt", false).unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
    files.create("b.txt", false).unwrap();
    assert_eq!(
        files.rename("b.txt", "folder/a.txt").unwrap_err().kind(),
        ErrorKind::AlreadyExists
    );
    assert_eq!(
        files.rename("b.txt", "../ide-outside.txt").unwrap_err().kind(),
        ErrorKind::PermissionDenied
    );
    files.rename("folder/a.txt", "folder/A.txt").unwrap();
    files.rename("folder", "renamed").unwrap();
    assert_eq!(files.read("renamed/A.txt").unwrap(), "kept");
    #[cfg(windows)]
    for path in ["b.txt:stream", "renamed/C:evil"] {
        let error = files.create(path, false).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidInput);
    }
}

#[test]
fn writes_only_over_what_was_read() {
    let files = open_empty("ide-files-expected");
    std::fs::write(files.root.join("a.txt"), "changed on disk").unwrap();
    assert!(files.write("a.txt", "mine", Some("as read")).is_err());
    assert_eq!(files.read("a.txt").unwrap(), "changed on disk");
    files.write("a.txt", "mine", Some("changed on disk")).unwrap();
    assert_eq!(files.read("a.txt").unwrap(), "mine");
}

#[test]
fn write_waits_for_the_lock_then_compares_what_the_holder_left() {
    let files = open_empty("ide-files-locked");
    let path = files.root.join("a.txt");
    std::fs::write(&path, "as read").unwrap();
    let mut holder = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
    holder.lock().unwrap();
    let waiting = std::thread::spawn(move || files.write("a.txt", "mine", Some("as read")));
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(!waiting.is_finished());
    holder.write_all(b"theirs!!").unwrap();
    drop(holder);
    assert!(waiting.join().unwrap().is_err());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "theirs!!");
}

#[test]
fn missing_keeps_only_paths_that_are_not_files_inside() {
    let paths = ["Cargo.toml", "src", "gone.rs", "../package.json"]
        .map(String::from)
        .to_vec();
    assert_eq!(open_crate().find_missing(paths), ["src", "gone.rs", "../package.json"]);
}

#[test]
fn searched_folders_are_ignore_lines_the_file_kept_out_of_git() {
    let files = open_empty("ide-files-searched");
    for folder in [".git/info", ".tasks", ".plans"] {
        std::fs::create_dir_all(files.root.join(folder)).unwrap();
    }
    files.set_searched(".tasks", true).unwrap();
    files.set_searched(".plans", true).unwrap();
    files.set_searched(".tasks", false).unwrap();
    assert_eq!(files.list_searched(), [".plans"]);
    assert_eq!(
        std::fs::read_to_string(files.root.join(".git/info/exclude")).unwrap(),
        "\n/.ignore\n"
    );
    assert!(files.set_searched("gone", true).is_err());
    assert!(files.set_searched(".tasks/\n*", true).is_err());
}

#[test]
fn lists_folders_first_inside_refuses_outside() {
    let files = open_crate();
    let entries = files.list("").unwrap();
    let first_file = entries.iter().position(|(_, folder, _)| !folder).unwrap();
    assert!(
        entries[..first_file]
            .iter()
            .any(|(name, folder, _)| name == "src" && *folder)
    );
    assert!(entries[first_file..].iter().all(|(_, folder, _)| !folder));
    let (_, _, modified) = entries.iter().find(|(name, _, _)| name == "Cargo.toml").unwrap();
    assert!(*modified > 0);
    assert_eq!(files.list("..").unwrap_err().kind(), ErrorKind::PermissionDenied);
}
