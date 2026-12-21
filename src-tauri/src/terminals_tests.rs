use super::*;
use crate::herdr::tests::remove_core_state;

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
                80,
                24,
                "w1",
                Channel::new(|_| Ok(())),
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
            if let InvokeResponseBody::Raw(bytes) = body {
                raw.lock().unwrap().extend(bytes);
            }
            Ok(())
        });
        let id = terminals
            .open(project, project, project, "k1", None, json!({}), 80, 24, "w1", events)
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
fn a_core_restart_reattaches_the_shown_shell_without_an_exit() {
    let project = std::env::temp_dir();
    let project = project.to_str().unwrap();
    with_core("restart", async |terminals| {
        let (output, messages) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
        let (raw, json) = (output.clone(), messages.clone());
        let events = Channel::new(move |body| {
            match body {
                InvokeResponseBody::Raw(bytes) => raw.lock().unwrap().extend(bytes),
                InvokeResponseBody::Json(message) => json.lock().unwrap().push(message),
            }
            Ok(())
        });
        let id = terminals
            .open(project, project, project, "k1", None, json!({}), 80, 24, "w1", events)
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
