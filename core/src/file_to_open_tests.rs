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
fn a_file_opens_in_the_deepest_open_project_holding_it_else_in_its_git_root_else_in_its_folder() {
    let root = std::env::temp_dir().join("ide-file-to-open");
    let _ = fs::remove_dir_all(&root);
    let source = root.join("outer").join("inner").join("src");
    fs::create_dir_all(&source).unwrap();
    let file = source.join("a.rs");
    fs::write(&file, "").unwrap();
    let text = |path: PathBuf| path.to_string_lossy().into_owned();
    let (outer, inner) = (text(root.join("outer")), text(root.join("outer/inner")));

    assert_eq!(
        find_project_holding(&file, [outer.clone(), inner.clone()]),
        Some((inner, "src/a.rs".into()))
    );
    assert_eq!(
        find_project_holding(&file, [outer.clone()]),
        Some((outer.clone(), "inner/src/a.rs".into()))
    );
    assert_eq!(find_project_holding(&file, [text(root.join("elsewhere"))]), None);
    assert_eq!(find_project_holding(&root.join("gone.rs"), [outer.clone()]), None);

    assert_eq!(find_project_folder(&file).unwrap(), text(source));
    git::read_output(Path::new(&outer), &["init"]).unwrap();
    assert_eq!(
        Path::new(&find_project_folder(&file).unwrap()).canonicalize().unwrap(),
        Path::new(&outer).canonicalize().unwrap()
    );
    fs::remove_dir_all(root).unwrap();
}
