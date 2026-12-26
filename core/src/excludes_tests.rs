use super::*;
use std::path::PathBuf;

fn project(name: &str, files: &[(&str, &str)]) -> PathBuf {
    let root = std::env::temp_dir().join(format!("ide-excludes-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("services/api")).unwrap();
    std::fs::write(root.join("setup.py"), "").unwrap();
    for (file, text) in files {
        std::fs::write(root.join(file), text).unwrap();
    }
    root
}

#[test]
fn edits_only_its_line_of_an_ignore_file() {
    let root = project("lines", &[(".gitignore", "# ours\r\n*.log")]);
    let read = || std::fs::read_to_string(root.join(".gitignore")).unwrap();
    set_excluded(&root, "services/api", List::Gitignore, true).unwrap();
    set_excluded(&root, "setup.py", List::Gitignore, true).unwrap();
    assert_eq!(read(), "# ours\r\n*.log\r\n/services/api/\r\n/setup.py\r\n");
    assert!(read_excludes(&root, "services/api").unwrap()[0].excluded);
    set_excluded(&root, "services/api", List::Gitignore, false).unwrap();
    assert_eq!(read(), "# ours\r\n*.log\r\n/setup.py\r\n");

    let lists: Vec<List> = read_excludes(&root, "setup.py")
        .unwrap()
        .iter()
        .map(|e| e.list)
        .collect();
    assert_eq!(lists, [List::Gitignore, List::Ignore]);
    assert!(set_excluded(&root, "../outside", List::Ignore, true).is_err());
    assert!(set_excluded(&root, "setup.py", List::Ty, true).is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn edits_only_its_entry_of_a_pyproject() {
    let before =
        "[project]\nname = \"a\"  # kept\n\n[tool.ruff]\nexclude = [\n    \"old\",  # why\n    \"./setup.py\",\n]\n";
    let root = project("pyproject", &[("pyproject.toml", before)]);
    let read = || std::fs::read_to_string(root.join("pyproject.toml")).unwrap();
    set_excluded(&root, "services/api", List::Ty, true).unwrap();
    assert_eq!(
        read(),
        format!("{before}\n[tool.ty.src]\nexclude = [\"services/api\"]\n")
    );
    let excluded =
        |path: &str| -> Vec<bool> { read_excludes(&root, path).unwrap().iter().map(|e| e.excluded).collect() };
    assert_eq!(excluded("services/api"), [false, false, true, false]);
    assert_eq!(excluded("setup.py"), [false, false, false, true]);

    set_excluded(&root, "setup.py", List::Ruff, false).unwrap();
    set_excluded(&root, "services/api", List::Ruff, true).unwrap();
    assert!(
        read().contains("exclude = [\n    \"old\",  # why\n]\nextend-exclude = [\"services/api\"]\n"),
        "{}",
        read()
    );
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn comments_stay_on_their_lines() {
    let array = "[tool.ty.src]\nexclude = [\n    # both old\n    \"a\",  # why a\n    \"b\",  # why b\n]\n";
    let edit = |text: &str, entry: &str, present: bool| {
        edit_arrays(text, &List::Ty.keys("pyproject.toml"), entry, present).unwrap()
    };
    let added = edit(array, "new", true);
    assert_eq!(added, array.replace("# why b\n", "# why b\n    \"new\",\n"));
    assert_eq!(edit(&added, "new", false), array);
    assert_eq!(
        edit(array, "b", false),
        array.replace("\n    \"b\",  # why b", "  # why b")
    );
}

#[test]
fn a_tools_own_file_comes_before_pyproject() {
    let list = "[src]\nexclude = [\n    \"old\"\n]\n";
    let root = project("own-file", &[("pyproject.toml", ""), ("ty.toml", list)]);
    set_excluded(&root, "services", List::Ty, true).unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join("ty.toml")).unwrap(),
        "[src]\nexclude = [\n    \"old\",\n    \"services\",\n]\n"
    );
    std::fs::remove_dir_all(root).unwrap();
}
