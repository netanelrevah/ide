use super::*;

#[test]
fn only_a_yes_updates() {
    for (answer, updates) in [
        ("y\n", true),
        ("YES\r\n", true),
        ("\n", false),
        ("n\n", false),
        ("", false),
        ("yep\n", false),
    ] {
        assert_eq!(ask_to_update(&mut answer.as_bytes()).unwrap(), updates, "{answer:?}");
    }
}

#[test]
fn a_later_build_or_the_release_is_newer() {
    assert!(IdeRelease::is_newer("0.2.0-canary.2", "0.2.0-canary.1").unwrap());
    assert!(IdeRelease::is_newer("0.2.0", "0.2.0-canary.2").unwrap());
    assert!(!IdeRelease::is_newer("0.2.0", "0.2.0").unwrap());
    assert!(!IdeRelease::is_newer("0.2.0-beta.1", "0.2.0-canary.1").unwrap());
}

#[test]
fn a_version_without_a_build_for_this_machine_is_no_update() {
    let release = |version: &str, platform: &str| -> IdeRelease {
        let build = serde_json::json!({ "signature": "", "url": "" });
        serde_json::from_value(serde_json::json!({ "version": version, "platforms": { platform: build } })).unwrap()
    };
    assert!(release("999.0.0", "other").pick_over(None).unwrap().is_none());
    let picked = release("998.0.0", &IdeRelease::platform()).pick_over(None).unwrap();
    let picked = release("999.0.0", "other").pick_over(picked).unwrap();
    assert_eq!(picked.unwrap().version, "998.0.0");
}

#[test]
fn an_approved_launch_goes_straight_to_the_app() {
    let options = UpdateOptions {
        lane: None,
        check: false,
        yes: false,
        approved: true,
    };
    let mut started = false;
    update(&options, |_| started = true).unwrap();
    assert!(started);
}
