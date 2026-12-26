// The user's `Path` in the registry, where the Windows installer puts `<install>\bin`, this command's folder. Here and
// not in NSIS, whose strings end at 1024 characters: it would cut a long `Path`.
use std::error::Error;
use windows_registry::{CURRENT_USER, Type, Value};

const FILE_NOT_FOUND: i32 = 0x8007_0002_u32 as i32;

pub fn add_command_folder() -> Result<(), Box<dyn Error>> {
    edit_user_path(add_folder)
}

pub fn remove_command_folder() -> Result<(), Box<dyn Error>> {
    edit_user_path(remove_folder)
}

/// Keeps the value's type: `REG_EXPAND_SZ` expands the `%USERPROFILE%` of other folders.
fn edit_user_path(edit: fn(&str, &str) -> String) -> Result<(), Box<dyn Error>> {
    let command = std::env::current_exe()?;
    let folder = command.parent().ok_or("no folder")?.to_string_lossy();
    let environment = CURRENT_USER.create("Environment")?;
    let (path, kind) = match environment.get_value("Path") {
        Ok(value) => (String::try_from(value.clone())?, value.ty()),
        Err(e) if e.code().0 == FILE_NOT_FOUND => (String::new(), Type::ExpandString),
        Err(e) => return Err(e.into()),
    };
    let edited = edit(&path, &folder);
    if edited != path {
        let mut value = Value::from(&*edited);
        value.set_ty(kind);
        environment.set_value("Path", &value)?;
    }
    Ok(())
}

fn add_folder(path: &str, folder: &str) -> String {
    if path.split(';').any(|entry| is_same_folder(entry, folder)) {
        return path.to_owned();
    }
    match path.trim_end_matches(';') {
        "" => folder.to_owned(),
        path => format!("{path};{folder}"),
    }
}

fn remove_folder(path: &str, folder: &str) -> String {
    let kept: Vec<_> = path.split(';').filter(|entry| !is_same_folder(entry, folder)).collect();
    kept.join(";")
}

fn is_same_folder(entry: &str, folder: &str) -> bool {
    entry.trim_end_matches('\\').to_lowercase() == folder.to_lowercase()
}

#[cfg(test)]
#[path = "windows_path_tests.rs"]
mod tests;
