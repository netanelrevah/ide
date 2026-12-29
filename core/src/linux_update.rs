use crate::linux_install::find_installation;
use crate::self_update::Manifest;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use minisign_verify::{PublicKey, Signature};
use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(serde::Deserialize)]
pub struct Download {
    signature: String,
    url: String,
}

pub fn install(manifest: Manifest) -> Result<(), Box<dyn Error>> {
    let installation = find_installation()?;
    let temporary = installation.with_file_name(format!("ide-update.{}", std::process::id()));
    fs::create_dir(&temporary)?;
    let installed = replace_installation(&manifest, &installation, &temporary);
    let removed = fs::remove_dir_all(&temporary);
    installed?;
    println!("Updated to {}", manifest.version);
    Ok(removed?)
}

fn replace_installation(manifest: &Manifest, installation: &Path, temporary: &Path) -> Result<(), Box<dyn Error>> {
    let Manifest { version, platforms } = manifest;
    let platform = format!("linux-{}", std::env::consts::ARCH);
    let Download { signature, url } = platforms
        .get(&platform)
        .ok_or_else(|| format!("{version} has no build for {platform}"))?;
    let tarball = temporary.join("ide.tar.gz");
    run(Command::new("curl")
        .args(["--proto", "=https", "--fail", "--location", "--show-error"])
        .args(["--progress-bar", "--url", url, "--output"])
        .arg(&tarball))?;
    verify(&fs::read(&tarball)?, signature, &public_key()?, version)?;
    run(Command::new("tar")
        .args(["--extract", "--gzip", "--file"])
        .arg(&tarball)
        .arg("--directory")
        .arg(temporary))?;
    let unpacked = temporary.join("ide.app");
    run(Command::new(unpacked.join("bin/ide")).args(["self", "version"]))?;
    Ok(swap(&unpacked, installation, &temporary.join("old"))?)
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
