use crate::app;
use crate::linux_install::find_installation;
use crate::update_lane::Lane;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use std::collections::HashMap;
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(serde::Deserialize)]
struct Manifest {
    version: String,
    platforms: HashMap<String, Download>,
}

#[derive(serde::Deserialize)]
struct Download {
    signature: String,
    url: String,
}

pub fn update(lane: Option<Lane>) -> Result<(), Box<dyn Error>> {
    let installation = find_installation()?;
    let data = app::data_folder().ok_or("no home folder")?;
    let lane = lane.unwrap_or_else(|| Lane::load(&data));
    let temporary = installation.with_file_name(format!("ide-update.{}", std::process::id()));
    fs::create_dir(&temporary)?;
    let updated = install_newer(lane, &installation, &temporary);
    let removed = fs::remove_dir_all(&temporary);
    match updated? {
        Some(version) => println!("Updated to {version}; a running IDE is still {}", crate::VERSION),
        None => println!("ide {} is up to date", crate::VERSION),
    }
    removed?;
    Ok(lane.save(&data)?)
}

fn install_newer(lane: Lane, installation: &Path, temporary: &Path) -> Result<Option<String>, Box<dyn Error>> {
    let manifest = temporary.join("latest.json");
    run(download(lane.endpoint(), &manifest).arg("--silent"))?;
    let Manifest { version, mut platforms } = serde_json::from_slice(&fs::read(manifest)?)?;
    if Version::parse(&version)? <= Version::parse(crate::VERSION)? {
        return Ok(None);
    }
    let platform = format!("linux-{}", std::env::consts::ARCH);
    let Download { signature, url } = platforms
        .remove(&platform)
        .ok_or_else(|| format!("{version} has no build for {platform}"))?;
    let tarball = temporary.join("ide.tar.gz");
    run(download(&url, &tarball).arg("--progress-bar"))?;
    verify(&fs::read(&tarball)?, &signature, &public_key()?, &version)?;
    run(Command::new("tar")
        .args(["--extract", "--gzip", "--file"])
        .arg(&tarball)
        .arg("--directory")
        .arg(temporary))?;
    let unpacked = temporary.join("ide.app");
    run(Command::new(unpacked.join("bin/ide")).args(["self", "version"]))?;
    swap(&unpacked, installation, &temporary.join("old"))?;
    Ok(Some(version))
}

fn download(url: &str, file: &PathBuf) -> Command {
    let mut curl = Command::new("curl");
    curl.args(["--proto", "=https", "--fail", "--location", "--show-error"])
        .arg("--output")
        .arg(file)
        .args(["--url", url]);
    curl
}

fn run(command: &mut Command) -> Result<(), Box<dyn Error>> {
    let program = command.get_program().to_string_lossy().into_owned();
    let status = command.status().map_err(|e| format!("{program}: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program}: {status}").into())
    }
}

fn public_key() -> Result<String, Box<dyn Error>> {
    let config: serde_json::Value = serde_json::from_str(include_str!("../../desktop/tauri.conf.json"))?;
    let key = config["plugins"]["updater"]["pubkey"].as_str();
    Ok(key.ok_or("no updater key")?.to_owned())
}

fn verify(tarball: &[u8], signature: &str, public_key: &str, version: &str) -> Result<(), Box<dyn Error>> {
    let decode = |text: &str| -> Result<String, Box<dyn Error>> { Ok(String::from_utf8(STANDARD.decode(text)?)?) };
    let signature = Signature::decode(&decode(signature)?)?;
    PublicKey::decode(&decode(public_key)?)?.verify(tarball, &signature, false)?;
    let signed_version = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"));
    if signed_version != Some(version) {
        return Err(format!(
            "signed for version {}, not {version}",
            signed_version.unwrap_or("unknown")
        )
        .into());
    }
    Ok(())
}

fn swap(new: &Path, installation: &Path, old: &Path) -> std::io::Result<()> {
    fs::rename(installation, old)?;
    fs::rename(new, installation).inspect_err(|_| {
        let _ = fs::rename(old, installation);
    })
}

#[cfg(test)]
#[path = "linux_update_tests.rs"]
mod tests;
