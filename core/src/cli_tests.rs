use super::*;

fn try_parse(arguments: &[&str]) -> Result<Cli, clap::Error> {
    Cli::try_parse_from(std::iter::once("ide").chain(arguments.iter().copied()))
}

fn parse(arguments: &[&str]) -> Cli {
    try_parse(arguments).unwrap()
}

#[test]
fn a_bare_launch_and_desktop_run_open_nothing() {
    assert!(parse(&[]).project().is_none());
    assert!(matches!(
        parse(&["desktop", "run"]).command,
        Some(Command::Desktop(Desktop::Run))
    ));
}

#[test]
fn a_path_and_open_project_open_that_project() {
    assert_eq!(parse(&["C:\\proj"]).project(), Some(Path::new("C:\\proj")));
    assert_eq!(
        parse(&["desktop", "open-project", "src"]).project(),
        Some(Path::new("src"))
    );
}

#[test]
fn open_file_opens_that_file_at_its_place() {
    assert_eq!(
        parse(&["desktop", "open-file", "a.rs:3:4"]).file(),
        Some(("a.rs", Some(Place { line: 3, column: 4 })))
    );
    assert_eq!(parse(&["desktop", "open-file", "a.rs"]).file(), Some(("a.rs", None)));
    assert_eq!(parse(&["a.rs"]).file(), None);
}

#[test]
fn restore_session_is_taken_after_anything() {
    assert!(parse(&["--restore-session"]).restore_session);
    let relaunch = parse(&["C:\\proj", "--restore-session"]);
    assert!(relaunch.restore_session);
    assert_eq!(relaunch.project(), Some(Path::new("C:\\proj")));
    assert!(parse(&["desktop", "run", "--restore-session"]).restore_session);
}

#[test]
fn a_second_updates_relaunch_repeats_restore_session() {
    assert!(parse(&["--restore-session", "--restore-session"]).restore_session);
}

#[test]
fn server_run_listens_on_localhost_unless_told() {
    let Some(Command::Server(Server::Run { listen, port, data })) = parse(&["server", "run"]).command else {
        panic!("server run")
    };
    assert_eq!((listen, port, data), (IpAddr::V4(Ipv4Addr::LOCALHOST), None, None));
    let Some(Command::Server(Server::Run { listen, port, data })) =
        parse(&["server", "run", "--listen", "0.0.0.0", "--port", "47330", "--data", "d"]).command
    else {
        panic!("server run")
    };
    assert_eq!(
        (listen, port, data),
        (IpAddr::V4(Ipv4Addr::UNSPECIFIED), Some(47330), Some(PathBuf::from("d")))
    );
}

#[test]
fn self_update_takes_the_lane_given() {
    let update = parse(&["self", "update", "--lane", "canary"]);
    assert_eq!(
        (update.is_self_update(), update.update_lane()),
        (true, Some(Lane::Canary))
    );
    let update = parse(&["self", "update"]);
    assert_eq!((update.is_self_update(), update.update_lane()), (true, None));
    assert!(!parse(&["self", "version"]).is_self_update());
}

#[test]
fn every_command_parses() {
    for arguments in [
        &["desktop", "open-file", "a.rs:3:4", "--wait"][..],
        &["desktop", "install-launcher"],
        &["self", "update", "--lane", "canary", "--yes"],
        &["self", "update", "--check"],
        &["self", "update", "--yes", "--approved"],
        &["self", "version"],
        &["self", "uninstall"],
        &["config", "get", "key"],
        &["config", "set", "key", "value"],
        &["config", "list"],
    ] {
        assert!(parse(arguments).command.is_some(), "{arguments:?}");
    }
}

#[test]
fn a_usage_error_is_refused() {
    for arguments in [
        &["server"][..],
        &["self", "update", "--lane", "nightly"],
        &["self", "update", "--check", "--yes"],
        &["C:\\proj", "server", "run"],
    ] {
        assert!(try_parse(arguments).is_err(), "{arguments:?}");
    }
}
