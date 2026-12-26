use super::*;
use std::os::unix::fs::symlink;

/// A home with `ide.app` installed and `bin/ide` linked to `target`; its `ide.app` and data home.
fn install(name: &str, target: &str) -> (PathBuf, PathBuf) {
    let local = fs::canonicalize(std::env::temp_dir()).unwrap().join(name);
    let _ = fs::remove_dir_all(&local);
    let installation = local.join("ide.app");
    for folder in ["bin", "ide.app/bin", "ide.app/share/applications", "share"] {
        fs::create_dir_all(local.join(folder)).unwrap();
    }
    for binary in ["ide.app/bin/ide", "bin/other"] {
        fs::write(local.join(binary), "").unwrap();
    }
    fs::write(
        installation.join("share").join(LAUNCHER),
        include_str!("../../desktop/ide.desktop"),
    )
    .unwrap();
    symlink(local.join(target), local.join("bin/ide")).unwrap();
    (installation, local.join("share"))
}

#[test]
fn the_launcher_starts_this_installation_and_goes_with_it() {
    let (installation, data_home) = install("ide-linux-install", "ide.app/bin/ide");
    let launcher = write_launcher(&installation, &data_home).unwrap();
    let entry = fs::read_to_string(&launcher).unwrap();
    let app = installation.display();
    assert!(
        entry.contains(&format!("\nExec=\"{app}/bin/ide\" desktop run\n")),
        "{entry}"
    );
    assert!(entry.contains(&format!("\nIcon={app}/{ICON}\n")), "{entry}");
    remove_installation(&installation, &data_home).unwrap();
    assert!(!installation.exists() && !launcher.exists());
    assert!(fs::symlink_metadata(installation.with_file_name("bin").join("ide")).is_err());
}

#[test]
fn another_programs_link_and_launcher_stay() {
    let (installation, data_home) = install("ide-linux-install-other", "bin/other");
    let launcher = data_home.join(LAUNCHER);
    fs::create_dir_all(launcher.parent().unwrap()).unwrap();
    fs::write(&launcher, "Exec=/usr/bin/other-ide").unwrap();
    remove_installation(&installation, &data_home).unwrap();
    assert!(!installation.exists() && launcher.exists());
    assert!(installation.with_file_name("bin").join("ide").exists());
}

#[test]
fn a_build_outside_ide_app_is_not_an_installation() {
    assert!(find_installation().is_err());
}
