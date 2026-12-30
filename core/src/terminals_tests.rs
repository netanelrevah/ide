use super::*;
use crate::herdr::tests::remove_core_state;
use crate::ipc::Body;

const SMALL: Size = Size { cols: 80, rows: 24 };
const LARGE: Size = Size { cols: 100, rows: 30 };

/// Runs `test` against its own core (never the user's), then stops that core and removes its state. A short session
/// name: on macOS the core's socket path holds it twice, within 103 bytes.
fn with_core(name: &str, test: impl AsyncFnOnce(Arc<Terminals>)) {
    let session = format!("ide-{name}-{}", std::process::id());
    let terminals = Arc::new(Terminals {
        session: Some(session.clone()),
        ..Terminals::default()
    });
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            test(terminals.clone()).await;
            let herdr = terminals.herdr().await.unwrap();
            herdr.call("server.stop", json!({})).await.unwrap();
        });
    remove_core_state(&session);
}

#[test]
fn a_shell_belongs_to_the_window_showing_it_until_its_project_detaches_then_kill_forgets_it() {
    let (project, other) = (std::env::temp_dir(), std::env::current_dir().unwrap());
    let (project, other) = (project.to_str().unwrap(), other.to_str().unwrap());
    with_core("owner", async |terminals| {
        let id = terminals
            .open(
                project,
                other,
                other,
                "k1",
                None,
                json!({"IDE_MCP_URL": "x"}),
                SMALL,
                "w1",
                Channel::new(|_| {}),
            )
            .await
            .unwrap();
        let in_other = [ProjectTerminal {
            id: id.clone(),
            checkout: other.into(),
            key: Some("k1".into()),
        }];
        assert_eq!(terminals.of_project(project, "w1").await.unwrap(), in_other);
        assert!(terminals.of_project(project, "w2").await.unwrap().is_empty());
        terminals.detach("w1", Some(other));
        assert!(terminals.of_project(project, "w2").await.unwrap().is_empty());
        terminals.detach("w1", Some(project));
        assert_eq!(terminals.of_project(project, "w2").await.unwrap(), in_other);
        let listed = terminals.list().await.unwrap();
        assert_eq!((listed[0].cwd.as_str(), &listed[0].window), (project, &None));
        terminals.kill(&id).await.unwrap();
        assert!(terminals.list().await.unwrap().is_empty());
    });
}

#[test]
fn reconnecting_backs_off_to_thirty_seconds_and_gives_up_after_the_limit() {
    let delays: Vec<Duration> = retry_delays(GIVE_UP_AFTER).collect();
    let waited: Duration = delays.iter().sum();
    assert_eq!(delays[..3], [250, 500, 1000].map(Duration::from_millis));
    assert_eq!(delays.iter().max(), Some(&Duration::from_secs(30)));
    assert!(waited >= GIVE_UP_AFTER && waited - *delays.last().unwrap() < GIVE_UP_AFTER);
}

#[test]
fn a_program_asking_the_cell_size_gets_the_one_the_window_showed() {
    let project = std::env::temp_dir();
    let project = project.to_str().unwrap();
    with_core("display", async |terminals| {
        let output = Arc::new(Mutex::new(Vec::new()));
        let raw = output.clone();
        let events = Channel::new(move |body| {
            if let Body::Raw(bytes) = body {
                raw.lock().unwrap().extend(bytes);
            }
        });
        let id = terminals
            .open(project, project, project, "k1", None, json!({}), SMALL, "w1", events)
            .await
            .unwrap();
        terminals.show_display(&id, json!({"cell": [15, 34]})).unwrap();
        // PowerShell takes the answer as typed keys, and PSReadLine colours them: the text without CSI sequences. bash's
        // readline would eat its `ESC [6;` as a key, so a Unix shell reads the answer itself.
        let ask = if cfg!(windows) {
            "[Console]::Write([char]27 + '[16t')\r"
        } else {
            "printf '\\033[16t'; read -rs -d t answer; echo \"${answer#*[}\"\r"
        };
        terminals.write(&id, ask.as_bytes()).unwrap();
        let typed = || {
            let shown = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
            let mut chars = shown.chars();
            let mut text = String::new();
            while let Some(c) = chars.next() {
                if c == '\x1b' && chars.next() == Some('[') {
                    chars.find(|c| ('@'..='~').contains(c));
                } else {
                    text.push(c);
                }
            }
            text
        };
        let answered = async {
            while !typed().contains("6;34;15") {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        };
        let answer = tokio::time::timeout(Duration::from_secs(20), answered).await;
        assert!(answer.is_ok(), "{:?}", typed());
        terminals.kill(&id).await.unwrap();
    });
}

#[test]
fn a_shell_two_ides_show_takes_the_size_of_the_one_in_use_and_tells_the_other() {
    let project = std::env::temp_dir();
    let project = project.to_str().unwrap();
    with_core("size", async |terminals| {
        let other = Arc::new(Terminals {
            session: terminals.session.clone(),
            ..Terminals::default()
        });
        let record = || {
            let messages = Arc::new(Mutex::new(Vec::new()));
            let json = messages.clone();
            let events = Channel::new(move |body| {
                if let Body::Json(message) = body {
                    json.lock()
                        .unwrap()
                        .push(serde_json::from_str::<Value>(&message).unwrap());
                }
            });
            (messages, events)
        };
        let hear_size = async |messages: &Mutex<Vec<Value>>, size: Size| {
            let size = json!({"kind": "size", "cols": size.cols, "rows": size.rows});
            let heard = async {
                while messages.lock().unwrap().last() != Some(&size) {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            };
            let heard = tokio::time::timeout(Duration::from_secs(10), heard).await;
            assert!(heard.is_ok(), "no {size} in {:?}", messages.lock().unwrap());
        };
        let (messages, events) = record();
        let id = terminals
            .open(project, project, project, "k1", None, json!({}), SMALL, "w1", events)
            .await
            .unwrap();
        let (other_messages, other_events) = record();
        other.attach(&id, LARGE, "w1", other_events).await.unwrap();
        // The core reads a connection in order: by the list's answer it has taken the reply.
        terminals.write_reply(&id, b"\x1b[O").unwrap();
        let listed = terminals.herdr().await.unwrap().call("terminal.list", json!({})).await;
        assert_eq!(listed.unwrap()["terminals"][0]["cols"], 100);
        hear_size(&messages, LARGE).await;
        terminals.resize(&id, SMALL).unwrap();
        hear_size(&other_messages, SMALL).await;
        terminals.kill(&id).await.unwrap();
    });
}

#[test]
fn a_core_restart_reattaches_the_shown_shell_without_an_exit() {
    let project = std::env::temp_dir();
    let project = project.to_str().unwrap();
    with_core("restart", async |terminals| {
        let (output, messages) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
        let (raw, json) = (output.clone(), messages.clone());
        let events = Channel::new(move |body| match body {
            Body::Raw(bytes) => raw.lock().unwrap().extend(bytes),
            Body::Json(message) => json.lock().unwrap().push(message),
        });
        let id = terminals
            .open(project, project, project, "k1", None, json!({}), SMALL, "w1", events)
            .await
            .unwrap();
        let before = terminals.current().unwrap();
        terminals.restart_core().await.unwrap();
        let reattached = async {
            while !String::from_utf8_lossy(&output.lock().unwrap()).contains("reattached") {
                if terminals.current().is_some_and(|now| !Arc::ptr_eq(&now, &before)) {
                    let _ = terminals.write(&id, b"echo reattached\r");
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(30), reattached).await.unwrap();
        assert!(!messages.lock().unwrap().iter().any(|m| m.contains("\"exit\"")));
        terminals.kill(&id).await.unwrap();
    });
}
