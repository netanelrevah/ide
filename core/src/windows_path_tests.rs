use super::*;

const FOLDER: &str = "C:\\Users\\me\\AppData\\Local\\ide\\bin";

#[test]
fn the_command_folder_is_added_once_after_the_others() {
    assert_eq!(add_folder("", FOLDER), FOLDER);
    let added = add_folder("%USERPROFILE%\\bin;C:\\tools;", FOLDER);
    assert_eq!(added, format!("%USERPROFILE%\\bin;C:\\tools;{FOLDER}"));
    assert_eq!(add_folder(&added, FOLDER), added);
    let other_spelling = format!("{}\\;C:\\tools", FOLDER.to_uppercase());
    assert_eq!(add_folder(&other_spelling, FOLDER), other_spelling);
}

#[test]
fn removing_the_command_folder_keeps_the_others_as_they_were() {
    let path = format!("%USERPROFILE%\\bin;{FOLDER}\\;;C:\\tools;");
    assert_eq!(remove_folder(&path, FOLDER), "%USERPROFILE%\\bin;;C:\\tools;");
    assert_eq!(remove_folder("C:\\tools;", FOLDER), "C:\\tools;");
    assert_eq!(remove_folder(FOLDER, FOLDER), "");
}
