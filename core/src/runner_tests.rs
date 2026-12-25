use super::*;
use std::sync::mpsc::{Receiver, channel};
use std::time::Duration;

fn command(argv: &[&str]) -> Vec<String> {
    argv.iter().map(|a| a.to_string()).collect()
}

fn run(runs: &Runs, pipeline: &[Vec<String>]) -> (u32, Receiver<Event>) {
    run_with(runs, pipeline, HashMap::new())
}

fn run_with(runs: &Runs, pipeline: &[Vec<String>], env: HashMap<String, String>) -> (u32, Receiver<Event>) {
    let (tx, rx) = channel();
    let id = start(runs, pipeline, ".", env, None, move |batch| {
        batch.into_iter().for_each(|e| tx.send(e).unwrap())
    })
    .unwrap();
    (id, rx)
}

#[cfg(windows)]
#[test]
fn fresh_environment_is_the_login_one_without_what_the_launcher_set() {
    // SAFETY: a name no other test reads or writes.
    unsafe { std::env::set_var("IDE_LAUNCHER_ONLY", "1") };
    let environment = fresh_environment();
    assert_eq!(environment.get_env("IDE_LAUNCHER_ONLY"), None);
    assert!(environment.get_env("PATH").is_some());
}

#[test]
fn a_login_environment_dump_ignores_profile_chatter_and_keeps_multiline_values() {
    let output =
        b"Last login\n\0IDE_ENVIRONMENT\0PATH=/opt/homebrew/bin:/bin\0VALUE=one\ntwo=three\0\0IDE_ENVIRONMENT_END\0bye";
    let environment = parse_environment(output).unwrap();
    assert_eq!(environment[0], ("PATH".into(), "/opt/homebrew/bin:/bin".into()));
    assert_eq!(environment[1], ("VALUE".into(), "one\ntwo=three".into()));
    assert_eq!(parse_environment(b"\0IDE_ENVIRONMENT\0PATH=/bin\0"), None);
}

#[test]
fn streams_output_then_exit() {
    let (_, rx) = run(&Runs::default(), &[command(&["rustc", "--version"])]);
    let events: Vec<Event> = rx.iter().collect();
    assert!(matches!(&events[0], Event::Stdout { line } if line.starts_with("rustc ")));
    assert_eq!(events.last(), Some(&Event::Exit { code: Some(0) }));
}

#[test]
fn a_lone_carriage_return_sends_progress_and_a_crlf_is_one_line_a_batch_per_read() {
    let (tx, rx) = channel();
    // One read each: "é" is split across the first two, and the last CRLF across the last two.
    let pipe = std::io::Cursor::new(b"\xc3".to_vec())
        .chain(std::io::Cursor::new(b"\xa9 1%\r2%\r\nlast\n\nsplit\r".to_vec()))
        .chain(std::io::Cursor::new(b"\nend".to_vec()));
    stream(
        pipe,
        move |batch| tx.send(batch).unwrap(),
        |line| Event::Stdout { line },
    )
    .join()
    .unwrap();
    let progress = |line: &str| Event::Progress { line: line.into() };
    let stdout = |line: &str| Event::Stdout { line: line.into() };
    assert_eq!(
        rx.iter().collect::<Vec<_>>(),
        [
            vec![
                progress("é 1%"),
                stdout("2%"),
                stdout("last"),
                stdout(""),
                progress("split")
            ],
            vec![stdout("split")],
            vec![stdout("end")]
        ]
    );
}

#[test]
fn pipes_each_command_into_the_next() {
    let pipeline = [
        command(&["rustc", "--version"]),
        command(&["git", "hash-object", "--stdin"]),
    ];
    let events: Vec<Event> = run(&Runs::default(), &pipeline).1.iter().collect();
    assert!(
        matches!(&events[..], [Event::Stdout { line }, Event::Exit { code: Some(0) }]
        if !line.is_empty() && line.chars().all(|c| c.is_ascii_hexdigit()))
    );
}

#[test]
fn the_input_is_the_first_commands_stdin() {
    let hash_of = |text: &[u8]| {
        let (tx, rx) = channel();
        let hash = command(&["git", "hash-object", "--stdin"]);
        let input = Some(text.to_vec());
        start(&Runs::default(), &[hash], ".", HashMap::new(), input, move |batch| {
            batch.into_iter().for_each(|e| tx.send(e).unwrap())
        })
        .unwrap();
        rx.iter().next()
    };
    assert!(matches!(hash_of(b"a\n"), Some(Event::Stdout { .. })));
    assert_eq!(hash_of(b"a\n"), hash_of(b"a\n"));
    assert_ne!(hash_of(b"a\n"), hash_of(b"b\n"));
}

#[test]
fn read_output_is_stdout_or_the_error() {
    assert!(
        read_output(&command(&["rustc", "--version"]), ".")
            .unwrap()
            .starts_with(b"rustc ")
    );
    assert!(read_output(&command(&["rustc", "--no-such-flag"]), ".").is_err());
}

#[test]
fn read_output_keeps_what_a_failing_command_printed() {
    let printing = if cfg!(windows) {
        command(&["cmd", "/c", "echo x& exit 1"])
    } else {
        command(&["/bin/sh", "-c", "echo x; exit 1"])
    };
    assert!(read_output(&printing, ".").unwrap().starts_with(b"x"));
}

#[test]
fn on_path_finds_programs_as_command_does() {
    assert!(on_path("rustc"));
    assert!(!on_path("no-such-program-anywhere"));
}

#[test]
fn the_callers_env_wins_over_the_fresh_one() {
    let echo = if cfg!(windows) {
        command(&["cmd", "/c", "echo", "%PATH%"])
    } else {
        command(&["/bin/sh", "-c", "echo $PATH"])
    };
    let env = HashMap::from([("PATH".to_string(), "no-such-folder".to_string())]);
    let (_, rx) = run_with(&Runs::default(), &[echo], env);
    assert_eq!(
        rx.recv().unwrap(),
        Event::Stdout {
            line: "no-such-folder".into()
        }
    );
}

#[test]
fn kill_ends_every_command() {
    let count = if cfg!(windows) { "-n" } else { "-c" };
    let pipeline = [
        command(&["ping", count, "30", "127.0.0.1"]),
        command(&["git", "hash-object", "--stdin"]),
    ];
    let runs = Runs::default();
    let (id, rx) = run(&runs, &pipeline);
    runs.kill(id).unwrap();
    let exited =
        std::iter::from_fn(|| rx.recv_timeout(Duration::from_secs(5)).ok()).any(|e| matches!(e, Event::Exit { .. }));
    assert!(exited);
    assert!(runs.0.lock().unwrap().is_empty());
}
