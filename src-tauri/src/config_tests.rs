use super::*;

#[test]
fn the_updates_endpoint_is_read_strictly() {
    let config: Config = toml::from_str("[updates]\nendpoint = \"http://localhost:8000/latest.json\"").unwrap();
    assert_eq!(
        config.updates.endpoint.as_deref(),
        Some("http://localhost:8000/latest.json")
    );
    assert!(toml::from_str::<Config>("[updates]\nendpont = \"http://localhost:8000/latest.json\"").is_err());
}
