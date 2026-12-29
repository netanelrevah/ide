// `ide self update`: the lane's newer version, and the user's word before it's installed. Linux installs it here
// (linux_update.rs), Windows and macOS have the desktop app do it.
use crate::app;
use crate::update_lane::Lane;
use semver::Version;
use std::error::Error;
use std::io::{BufRead, IsTerminal, Write};
use std::process::{Command, Stdio};

#[derive(clap::Args, Debug)]
pub struct UpdateOptions {
    /// The lane to update from, and to keep; the saved one by default.
    #[arg(long, value_enum)]
    pub lane: Option<Lane>,
    /// Only says whether there's a newer version.
    #[arg(long, conflicts_with = "yes")]
    check: bool,
    /// Updates without asking, for scripts.
    #[arg(long)]
    yes: bool,
    /// This command's to the desktop app it starts: the user was asked already.
    #[arg(long, hide = true)]
    approved: bool,
}

#[derive(serde::Deserialize)]
pub struct Manifest {
    pub version: String,
    #[cfg(target_os = "linux")]
    pub platforms: std::collections::HashMap<String, crate::linux_update::Download>,
}

pub fn update(options: &UpdateOptions, run_desktop: impl FnOnce(&[&str])) -> Result<(), Box<dyn Error>> {
    if options.approved {
        run_desktop(&[]);
        return Ok(());
    }
    if !options.check {
        check_is_installed()?;
    }
    let data = app::data_folder().ok_or("no home folder")?;
    let manifest = fetch_newest(options.lane.unwrap_or_else(|| Lane::load(&data)))?;
    if !is_newer(&manifest.version, crate::VERSION)? {
        println!("ide {} is up to date", crate::VERSION);
        if let (Some(lane), false) = (options.lane, options.check) {
            lane.save(&data)?;
        }
        return Ok(());
    }
    println!("{} is available (you have {}).", manifest.version, crate::VERSION);
    if options.check {
        return Ok(());
    }
    if has_desktop() {
        println!("The IDE will restart if it's running; your shells keep running.");
    }
    if cfg!(target_os = "linux") {
        println!("A running `ide server run` stays on the old version until you restart it.");
    }
    if !options.yes {
        if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
            return Err("no terminal to ask in; add --yes to update".into());
        }
        if !ask_to_update(&mut std::io::stdin().lock())? {
            return Ok(());
        }
    }
    #[cfg(target_os = "linux")]
    {
        crate::linux_update::install(manifest)?;
        if let Some(lane) = options.lane {
            lane.save(&data)?;
        }
    }
    #[cfg(not(target_os = "linux"))]
    println!("The IDE is downloading it, and restarts once it's ready.");
    if has_desktop() {
        run_desktop(&["--approved"]);
    }
    Ok(())
}

/// Linux without a display (a server, a container) can't run the desktop app, even to reach a running one.
fn has_desktop() -> bool {
    cfg!(not(target_os = "linux"))
        || ["DISPLAY", "WAYLAND_DISPLAY"]
            .iter()
            .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
}

fn check_is_installed() -> Result<(), Box<dyn Error>> {
    #[cfg(target_os = "linux")]
    crate::linux_install::find_installation()?;
    if cfg!(all(debug_assertions, not(target_os = "linux"))) {
        return Err("a dev build doesn't update".into());
    }
    Ok(())
}

/// The lane's latest.json, or `[updates] folder`'s when newer, as the desktop app picks (Linux has no local releases).
fn fetch_newest(lane: Lane) -> Result<Manifest, Box<dyn Error>> {
    let fetched = Command::new("curl")
        .args(["--proto", "=https", "--fail", "--location", "--show-error", "--silent"])
        .args(["--url", lane.endpoint()])
        .stderr(Stdio::inherit())
        .output()
        .map_err(|e| format!("curl: {e}"))?;
    if !fetched.status.success() {
        return Err(format!("curl: {}", fetched.status).into());
    }
    let manifest: Manifest = serde_json::from_slice(&fetched.stdout)?;
    #[cfg(not(target_os = "linux"))]
    if let Some(folder) = crate::config::Config::load()?.updates.folder {
        let local: Manifest = serde_json::from_slice(&std::fs::read(folder.join("latest.json"))?)?;
        if is_newer(&local.version, &manifest.version)? {
            return Ok(local);
        }
    }
    Ok(manifest)
}

fn is_newer(version: &str, than: &str) -> Result<bool, semver::Error> {
    Ok(Version::parse(version)? > Version::parse(than)?)
}

fn ask_to_update(input: &mut impl BufRead) -> std::io::Result<bool> {
    print!("Update? [y/N] ");
    std::io::stdout().flush()?;
    let mut answer = String::new();
    input.read_line(&mut answer)?;
    Ok(matches!(answer.trim().to_lowercase().as_str(), "y" | "yes"))
}

#[cfg(test)]
#[path = "self_update_tests.rs"]
mod tests;
