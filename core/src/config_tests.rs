use super::*;

#[test]
fn the_updates_folder_is_read_strictly() {
    let config: Config = toml::from_str("[updates]\nfolder = 'C:/ide-releases'").unwrap();
    assert_eq!(config.updates.folder, Some(PathBuf::from("C:/ide-releases")));
    assert!(toml::from_str::<Config>("[updates]\nfoldr = 'C:/ide-releases'").is_err());
}
