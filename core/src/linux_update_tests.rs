use super::*;

const PUBLIC_KEY: &str = "untrusted comment: minisign public key: A49EF4746FA6E6D7\nRWTX5qZvdPSepDGWg2bz8n6ArQnBMwgQK1geVosorcbLzcunD+KJ+cYe";
const SIGNATURE: &str = "untrusted comment: signature from tauri secret key\nRUTX5qZvdPSepPF2zsjvP/L/TQtBLRnWRvaq+4omK1UEugtQp/USrGiI1v762sDy3id3aor7bRC9ETyeot6lMHHrWoZ5hjUM1Qc=\ntrusted comment: timestamp:1791649051\tfile:payload\tversion:2.0.0\nDDq2CLOEl5cQmC2eJRHlnZPVViOZsu1CjpPKQoei4A/XBfkDqGO0B+QMrcrHgEQ5qV3mne75tdFWhJpqUXh9AA==";

fn verify_signed(tarball: &[u8], signature: &str, version: &str) -> Result<(), Box<dyn Error>> {
    let build = PlatformBuild {
        signature: STANDARD.encode(signature),
        url: String::new(),
    };
    build.verify(tarball, &STANDARD.encode(PUBLIC_KEY), version)
}

#[test]
fn only_the_signed_bytes_and_version_pass() {
    verify_signed(b"test", SIGNATURE, "2.0.0").unwrap();
    assert!(verify_signed(b"tampered", SIGNATURE, "2.0.0").is_err());
    assert!(verify_signed(b"test", SIGNATURE, "3.0.0").is_err());
    let relabelled = SIGNATURE.replace("version:2.0.0", "version:3.0.0");
    assert!(verify_signed(b"test", &relabelled, "3.0.0").is_err());
}

#[test]
fn the_release_key_decodes() {
    let key = String::from_utf8(STANDARD.decode(PlatformBuild::public_key().unwrap()).unwrap()).unwrap();
    PublicKey::decode(&key).unwrap();
}

#[test]
fn a_failed_swap_keeps_the_installation() {
    let folder = std::env::temp_dir().join("ide-linux-update");
    let _ = fs::remove_dir_all(&folder);
    let [new, installation, old] = ["new", "ide.app", "old"].map(|name| folder.join(name));
    fs::create_dir_all(&installation).unwrap();
    fs::write(installation.join("version"), "1").unwrap();
    assert!(PlatformBuild::swap(&new, &installation, &old).is_err());
    assert_eq!(fs::read_to_string(installation.join("version")).unwrap(), "1");
    fs::create_dir(&new).unwrap();
    fs::write(new.join("version"), "2").unwrap();
    PlatformBuild::swap(&new, &installation, &old).unwrap();
    assert_eq!(fs::read_to_string(installation.join("version")).unwrap(), "2");
}
