use super::*;
use std::fs;

#[test]
fn a_place_is_the_numbers_after_the_path() {
    let place = |line, column| Some(Place { line, column });
    assert_eq!(split_place("a.rs"), ("a.rs", None));
    assert_eq!(split_place("a.rs:3"), ("a.rs", place(3, 1)));
    assert_eq!(split_place("C:\\a\\b.rs:3:4"), ("C:\\a\\b.rs", place(3, 4)));
    assert_eq!(split_place("C:\\a\\b.rs"), ("C:\\a\\b.rs", None));
    assert_eq!(split_place("a.rs:0"), ("a.rs:0", None));
}

#[test]
fn a_files_window_works_in_its_git_root_else_in_its_folder() {
    let root = std::env::temp_dir().join("ide-file-to-open");
    let _ = fs::remove_dir_all(&root);
    let source = root.join("repository").join("src");
    fs::create_dir_all(&source).unwrap();
    let file = source.join("a.rs");
    fs::write(&file, "").unwrap();
    let check = |in_repository, folder: &Path| {
        let place = Some(Place { line: 2, column: 3 });
        let found = find_window_file(&file, place).unwrap();
        assert_eq!((found.in_repository, found.place), (in_repository, place));
        assert!(Path::new(&found.path).starts_with(&found.folder));
        for (found, expected) in [(found.folder, folder), (found.path, &file)] {
            assert_eq!(
                Path::new(&found).canonicalize().unwrap(),
                expected.canonicalize().unwrap()
            );
        }
    };

    check(false, &source);
    Repository::new(root.join("repository")).read_output(&["init"]).unwrap();
    check(true, &root.join("repository"));
    assert!(find_window_file(&source.join("gone.rs"), None).is_err());
    fs::remove_dir_all(root).unwrap();
}
