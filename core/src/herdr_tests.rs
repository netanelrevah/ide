use super::*;

/// Removes test core `session`'s state: under XDG_STATE_HOME when set, else LOCALAPPDATA / `~/.local/state`, as hc puts it.
pub(crate) fn remove_core_state(session: &str) {
    let home = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(windows) {
                PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
            } else {
                std::env::home_dir().unwrap().join(".local/state")
            }
        });
    std::fs::remove_dir_all(home.join("herdr-core").join(session)).unwrap();
}

/// The test shell, its prompt, an echo of the user's name, the line printing its size and the size printed at 100×30.
#[cfg(windows)]
const SHELL: ([&str; 2], &str, &str, &str, &str) =
    (["cmd.exe", "/q"], ">", "echo hi-%username%-there", "mode con", "100");
#[cfg(not(windows))]
const SHELL: ([&str; 2], &str, &str, &str, &str) =
    (["/bin/sh", "-i"], "$", "echo hi-$USER-there", "stty size", "30 100");

/// Output until `wanted` shows, failing on CLOSE or after ten seconds; returns everything read.
async fn read_until(frames: &mut mpsc::UnboundedReceiver<(u8, Vec<u8>)>, wanted: &str) -> String {
    let mut seen = String::new();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while !seen.contains(wanted) {
            match frames.recv().await.expect("stream open") {
                (DATA, bytes) => seen.push_str(&String::from_utf8_lossy(&bytes)),
                (CLOSE, reason) => panic!("closed: {}", String::from_utf8_lossy(&reason)),
                _ => {}
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {wanted:?} in {seen:?}"));
    seen
}

#[test]
fn a_shell_run_through_hc_paints_echoes_resizes_and_closes_with_its_exit_code() {
    let session = format!("ide-test-{}", std::process::id());
    let (argv, prompt, echo, print_size, size) = SHELL;
    let user = std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" }).unwrap();
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let herdr = Herdr::connect(Some(&session)).await.unwrap();
            let run = herdr
                .call("terminal.run", json!({"argv": argv, "size": {"cols": 80, "rows": 24}}))
                .await
                .unwrap();
            let terminal = run["address"].as_str().unwrap().to_owned();
            let (to_test, mut frames) = mpsc::unbounded_channel();
            let sink: Sink = Box::new(move |kind, payload| {
                let _ = to_test.send((kind, payload));
            });
            let attached = herdr
                .open(
                    "terminal.attach",
                    json!({"terminal": terminal, "cols": 80, "rows": 24}),
                    sink,
                )
                .await
                .unwrap();
            let channel = attached["channel"].as_u64().unwrap() as u32;
            read_until(&mut frames, prompt).await;
            herdr.send(channel, DATA, format!("{echo}\r").as_bytes()).unwrap();
            read_until(&mut frames, &format!("hi-{user}-there")).await;
            herdr.send(channel, RESIZE, &[100, 0, 30, 0]).unwrap();
            herdr.send(channel, DATA, format!("{print_size}\r").as_bytes()).unwrap();
            read_until(&mut frames, size).await;
            herdr.send(channel, DATA, b"exit 3\r").unwrap();
            let reason = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                loop {
                    if let (CLOSE, reason) = frames.recv().await.unwrap() {
                        return serde_json::from_slice::<Value>(&reason).unwrap();
                    }
                }
            })
            .await
            .unwrap();
            assert_eq!((&reason["reason"], &reason["exit_code"]), (&json!("exited"), &json!(3)));
            herdr.call("server.stop", json!({})).await.unwrap();
        });
    remove_core_state(&session);
}
