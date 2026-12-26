// The Linux install that site/install.sh unpacks, `~/.local/ide.app`: its launcher entry and its removal.
use crate::app;
use std::error::Error;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

const ICON: &str = "share/icons/hicolor/512x512/apps/ide.png";
const LAUNCHER: &str = "applications/ide.desktop";

pub fn install_launcher() -> Result<(), Box<dyn Error>> {
    let launcher = write_launcher(&find_installation()?, &find_data_home()?)?;
    println!("Added {}", launcher.display());
    Ok(())
}

/// Asks before deleting the app's data, as the Windows uninstaller does; no answer keeps it.
pub fn uninstall() -> Result<(), Box<dyn Error>> {
    let installation = find_installation()?;
    let data = app::data_folder().ok_or("no home folder")?;
    let mut answer = String::new();
    if data.exists() {
        print!(
            "Delete the IDE's data too (notes, recent projects), {}? [y/N] ",
            data.display()
        );
        std::io::stdout().flush()?;
        std::io::stdin().read_line(&mut answer)?;
    }
    remove_installation(&installation, &find_data_home()?)?;
    if matches!(answer.trim(), "y" | "Y" | "yes") {
        fs::remove_dir_all(data)?;
    }
    println!("Removed {}", installation.display());
    Ok(())
}

/// The `ide.app` this binary is in, links resolved: any other folder (a dev build's `target`) isn't ours to remove.
pub fn find_installation() -> Result<PathBuf, Box<dyn Error>> {
    let binary = std::env::current_exe()?.canonicalize()?;
    let folder = binary.ancestors().nth(2).filter(|folder| folder.ends_with("ide.app"));
    Ok(folder
        .ok_or_else(|| format!("{} wasn't installed by install.sh", binary.display()))?
        .to_owned())
}

fn find_data_home() -> Result<PathBuf, Box<dyn Error>> {
    let data = app::data_folder().ok_or("no home folder")?;
    Ok(data.parent().ok_or("no data folder")?.to_owned())
}

/// The packed entry with absolute paths: a desktop session may not have `~/.local/bin` on PATH.
fn write_launcher(installation: &Path, data_home: &Path) -> std::io::Result<PathBuf> {
    let entry = fs::read_to_string(installation.join("share").join(LAUNCHER))?
        .replace(
            "Exec=ide",
            &format!("Exec=\"{}\"", installation.join("bin/ide").display()),
        )
        .replace("Icon=ide", &format!("Icon={}", installation.join(ICON).display()));
    let launcher = data_home.join(LAUNCHER);
    fs::create_dir_all(data_home.join("applications"))?;
    fs::write(&launcher, entry)?;
    Ok(launcher)
}

/// The command's link and the launcher entry go only if they are this installation's.
fn remove_installation(installation: &Path, data_home: &Path) -> std::io::Result<()> {
    let link = installation.with_file_name("bin").join("ide");
    if fs::canonicalize(&link).is_ok_and(|target| target.starts_with(installation)) {
        fs::remove_file(link)?;
    }
    let launcher = data_home.join(LAUNCHER);
    match fs::read_to_string(&launcher) {
        Ok(entry) if entry.contains(&*installation.to_string_lossy()) => fs::remove_file(launcher)?,
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    fs::remove_dir_all(installation)
}

#[cfg(test)]
#[path = "linux_install_tests.rs"]
mod tests;
