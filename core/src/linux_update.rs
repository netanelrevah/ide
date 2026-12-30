use crate::checked_command::CheckedCommand;
use crate::linux_install::find_installation;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use minisign_verify::{PublicKey, Signature};
use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(serde::Deserialize)]
pub struct PlatformBuild {
    signature: String,
    url: String,
}

impl PlatformBuild {
    pub fn install(&self, version: &str) -> Result<(), Box<dyn Error>> {
        let installation = find_installation()?;
        let temporary = installation.with_file_name(format!("ide-update.{}", std::process::id()));
        fs::create_dir(&temporary)?;
        let installed = self.replace_installation(version, &installation, &temporary);
        let removed = fs::remove_dir_all(&temporary);
        installed?;
        println!("Updated to {version}");
        Ok(removed?)
    }

    fn replace_installation(&self, version: &str, installation: &Path, temporary: &Path) -> Result<(), Box<dyn Error>> {
        let tarball = temporary.join("ide.tar.gz");
        CheckedCommand(
            Command::new("curl")
                .args(["--proto", "=https", "--fail", "--location", "--show-error"])
                .args(["--progress-bar", "--url", &self.url, "--output"])
                .arg(&tarball),
        )
        .run()?;
        self.verify(&fs::read(&tarball)?, &Self::public_key()?, version)?;
        CheckedCommand(
            Command::new("tar")
                .args(["--extract", "--gzip", "--file"])
                .arg(&tarball)
                .arg("--directory")
                .arg(temporary),
        )
        .run()?;
        let unpacked = temporary.join("ide.app");
        CheckedCommand(Command::new(unpacked.join("bin/ide")).args(["self", "version"])).run()?;
        Ok(Self::swap(&unpacked, installation, &temporary.join("old"))?)
    }

    fn public_key() -> Result<String, Box<dyn Error>> {
        let config: serde_json::Value = serde_json::from_str(include_str!("../../desktop/tauri.conf.json"))?;
        let key = config["plugins"]["updater"]["pubkey"].as_str();
        Ok(key.ok_or("no updater key")?.to_owned())
    }

    fn verify(&self, tarball: &[u8], public_key: &str, version: &str) -> Result<(), Box<dyn Error>> {
        let decode = |text: &str| -> Result<String, Box<dyn Error>> { Ok(String::from_utf8(STANDARD.decode(text)?)?) };
        let signature = Signature::decode(&decode(&self.signature)?)?;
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
}

#[cfg(test)]
#[path = "linux_update_tests.rs"]
mod tests;
