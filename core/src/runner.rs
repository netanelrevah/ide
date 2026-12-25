// Runner: the one-shot and long-running runs the IDE spawns itself (git, tasks), their output streamed in lines.
// Shells live in herdr-core (terminals.rs).
use portable_pty::CommandBuilder;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

/// Live runs by their last command's pid, the run id: a pipeline's processes, in order.
#[derive(Clone, Default)]
pub struct Runs(Arc<Mutex<HashMap<u32, Vec<Child>>>>);

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event {
    Stdout {
        line: String,
    },
    Stderr {
        line: String,
    },
    /// A `\r`-ended line (a progress bar): the next event replaces it.
    Progress {
        line: String,
    },
    Exit {
        code: Option<i32>,
    },
}

impl Runs {
    pub fn kill(&self, id: u32) -> std::io::Result<()> {
        let mut runs = self.0.lock().unwrap();
        runs.get_mut(&id).map_or(Ok(()), |children| {
            children.iter_mut().map(Child::kill).fold(Ok(()), Result::and)
        })
    }
    /// On quit: nothing the IDE started outlives it.
    pub fn kill_all(&self) {
        for child in self.0.lock().unwrap().values_mut().flatten() {
            let _ = child.kill();
        }
    }
}

/// Spawns `pipeline`, each command's stdout feeding the next one's stdin (the first's is `input`, none by default),
/// and returns its run id. The last command's output lines and every command's error lines go to `send`, a batch per
/// pipe read (one IPC message, not one per line: a 40k-line status would flood the webview), then `Exit` with the last
/// command's code.
pub fn start(
    runs: &Runs,
    pipeline: &[Vec<String>],
    cwd: &str,
    env: HashMap<String, String>,
    mut input: Option<Vec<u8>>,
    send: impl Fn(Vec<Event>) + Clone + Send + 'static,
) -> std::io::Result<u32> {
    let base = fresh_environment();
    let mut children: Vec<Child> = Vec::new();
    for argv in pipeline {
        let stdin = children.last_mut().map_or_else(
            || if input.is_some() { Stdio::piped() } else { Stdio::null() },
            |c| c.stdout.take().expect("piped").into(),
        );
        match spawn(argv, cwd, &base, &env, stdin) {
            Ok(mut child) => {
                if let (Some(input), Some(mut pipe)) = (input.take(), child.stdin.take()) {
                    // Off this thread: a command that fills its output before reading all its input would block it.
                    std::thread::spawn(move || {
                        let _ = pipe.write_all(&input);
                    });
                }
                children.push(child);
            }
            Err(e) => {
                for mut child in children {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                return Err(e);
            }
        }
    }
    let last = children.last_mut().ok_or(std::io::ErrorKind::InvalidInput)?;
    let id = last.id();
    let mut readers = vec![stream(last.stdout.take().expect("piped"), send.clone(), |line| {
        Event::Stdout { line }
    })];
    readers.extend(children.iter_mut().map(|c| {
        stream(c.stderr.take().expect("piped"), send.clone(), |line| Event::Stderr {
            line,
        })
    }));
    runs.0.lock().unwrap().insert(id, children);
    let runs = runs.clone();
    // Every pipe at EOF means the processes are exiting; reap them outside the lock.
    std::thread::spawn(move || {
        for reader in readers {
            let _ = reader.join();
        }
        let children = runs.0.lock().unwrap().remove(&id).unwrap_or_default();
        let codes: Vec<Option<i32>> = children
            .into_iter()
            .map(|mut c| c.wait().ok().and_then(|s| s.code()))
            .collect();
        send(vec![Event::Exit {
            code: codes.last().copied().flatten(),
        }]);
    });
    Ok(id)
}

pub(crate) fn fresh_environment() -> CommandBuilder {
    let mut command = CommandBuilder::new("");
    use_fresh_environment(&mut command);
    command
}

/// Gives `command` a fresh login's environment, as Explorer would start it: what was installed since the IDE started is
/// found, and what the IDE's launcher set doesn't leak in (a Claude Code session's NO_COLOR and child-session marker, a
/// shell's venv). macOS inherits the process's, the login shell's since startup (`adopt_login_environment`).
#[cfg_attr(not(windows), allow(unused_variables))]
pub fn use_fresh_environment(command: &mut CommandBuilder) {
    #[cfg(windows)]
    if let Some(variables) = login_environment() {
        command.env_clear();
        for (key, value) in variables {
            command.env(key, value);
        }
    }
}

#[cfg(windows)]
fn login_environment() -> Option<Vec<(std::ffi::OsString, std::ffi::OsString)>> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{TOKEN_DUPLICATE, TOKEN_QUERY};
    use windows_sys::Win32::System::Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &mut token) } == 0 {
        return None;
    }
    let mut block = std::ptr::null_mut();
    let created = unsafe { CreateEnvironmentBlock(&mut block, token, 0) } != 0;
    unsafe { CloseHandle(token) };
    if !created {
        return None;
    }
    // UTF-16 "key=value\0" entries, an empty one ending the block; a key may start with '=' (a drive's directory).
    let mut variables = Vec::new();
    let mut entry = block as *const u16;
    loop {
        let length = (0..).take_while(|&i| unsafe { *entry.add(i) } != 0).count();
        if length == 0 {
            break;
        }
        let text = unsafe { std::slice::from_raw_parts(entry, length) };
        if let Some(equals) = text.iter().skip(1).position(|&c| c == u16::from(b'=')) {
            let (key, value) = text.split_at(equals + 1);
            variables.push((OsString::from_wide(key), OsString::from_wide(&value[1..])));
        }
        entry = unsafe { entry.add(length + 1) };
    }
    unsafe { DestroyEnvironmentBlock(block) };
    Some(variables)
}

/// The argument that makes the IDE print its environment and exit: the login shell runs it, as its child.
#[cfg(target_os = "macos")]
pub const DUMP_ENVIRONMENT: &str = "--dump-environment";
#[cfg(any(target_os = "macos", test))]
const ENVIRONMENT_START: &[u8] = b"\0IDE_ENVIRONMENT\0";
#[cfg(any(target_os = "macos", test))]
const ENVIRONMENT_END: &[u8] = b"\0IDE_ENVIRONMENT_END\0";

/// `key=value` entries, each ending in NUL: a value may hold newlines, and Darwin's `env` has no `-0`.
#[cfg(target_os = "macos")]
pub fn dump_environment() {
    let mut stdout = std::io::stdout().lock();
    for (key, value) in std::env::vars_os() {
        let _ = stdout.write_all(&[key.as_encoded_bytes(), b"=", value.as_encoded_bytes(), b"\0"].concat());
    }
}

/// A Dock- or Finder-started app gets launchd's bare environment, so Homebrew's git, rg, fd and the rest aren't on
/// PATH: the login shell's environment becomes the process's own, for every child to inherit. Called first in `main`.
/// Interactive too, as VS Code resolves it: zsh reads `.zshrc` only then, and installers (Claude Code's
/// `~/.local/bin`) put PATH there. A failing or hanging profile (5 s) leaves launchd's.
#[cfg(target_os = "macos")]
pub fn adopt_login_environment() {
    let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
    let Ok(executable) = std::env::current_exe() else {
        return;
    };
    let script = format!(
        "printf '\\0IDE_ENVIRONMENT\\0'; \"$IDE_EXECUTABLE\" {DUMP_ENVIRONMENT}; printf '\\0IDE_ENVIRONMENT_END\\0'"
    );
    let Ok(mut child) = Command::new(shell)
        .args(["-i", "-l", "-c", &script])
        .env("IDE_EXECUTABLE", executable)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let mut stdout = child.stdout.take().expect("piped");
    let (sender, receiver) = std::sync::mpsc::channel();
    // Up to the end marker, not EOF: a profile's background job may keep the pipe open.
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let mut buffer = [0; 8192];
        while let Ok(read @ 1..) = stdout.read(&mut buffer) {
            output.extend_from_slice(&buffer[..read]);
            if output
                .windows(ENVIRONMENT_END.len())
                .any(|part| part == ENVIRONMENT_END)
            {
                break;
            }
        }
        let _ = sender.send(output);
    });
    let output = receiver.recv_timeout(std::time::Duration::from_secs(5));
    let _ = child.kill();
    let _ = child.wait();
    for (key, value) in output.ok().as_deref().and_then(parse_environment).unwrap_or_default() {
        // SAFETY: the reader thread is done or only reads its pipe; no other thread exists yet.
        unsafe { std::env::set_var(key, value) };
    }
}

/// The entries between the markers, in `dump_environment`'s form; None when the dump isn't whole. Text around the
/// markers is a profile's own output; an entry that isn't UTF-8 is left out.
#[cfg(any(target_os = "macos", test))]
pub fn parse_environment(output: &[u8]) -> Option<Vec<(String, String)>> {
    let find = |bytes: &[u8], marker: &[u8]| bytes.windows(marker.len()).position(|part| part == marker);
    let start = find(output, ENVIRONMENT_START)? + ENVIRONMENT_START.len();
    let dump = &output[start..start + find(&output[start..], ENVIRONMENT_END)?];
    let entries = dump.strip_suffix(b"\0")?.split(|&byte| byte == 0);
    let entry = |bytes| {
        let (key, value) = std::str::from_utf8(bytes).ok()?.split_once('=')?;
        (!key.is_empty()).then(|| (key.to_owned(), value.to_owned()))
    };
    Some(entries.filter_map(entry).collect())
}

/// What `argv` printed to stdout when it ran to the end in `cwd`; fails with what it printed to stderr when it exited
/// non-zero and printed nothing (fd exits non-zero for a folder it can't read, and lists the rest).
pub fn read_output(argv: &[String], cwd: &str) -> std::io::Result<Vec<u8>> {
    let output = spawn(argv, cwd, &fresh_environment(), &HashMap::new(), Stdio::null())?.wait_with_output()?;
    if output.status.success() || !output.stdout.is_empty() {
        Ok(output.stdout)
    } else {
        Err(std::io::Error::other(
            String::from_utf8_lossy(&output.stderr).trim_end().to_owned(),
        ))
    }
}

/// Whether `program` is on the fresh PATH as `Command` finds it: `<program>.exe` on Windows (it never tries `PATHEXT`).
pub fn on_path(program: &str) -> bool {
    let file = if cfg!(windows) {
        format!("{program}.exe")
    } else {
        program.into()
    };
    fresh_environment()
        .get_env("PATH")
        .is_some_and(|p| std::env::split_paths(p).any(|d| d.join(&file).is_file()))
}

pub(crate) fn spawn(
    argv: &[String],
    cwd: &str,
    base: &CommandBuilder,
    env: &HashMap<String, String>,
    stdin: Stdio,
) -> std::io::Result<Child> {
    let (program, args) = argv.split_first().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut command = Command::new(program);
    // No console window flashing up per run in the windowless release build.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    command
        .args(args)
        .current_dir(cwd)
        .envs(base.iter_full_env_as_str())
        .envs(env)
        .stdin(stdin)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
}

// Lossy, so a non-UTF-8 line (OEM code page tools) can't stop the pipe from draining. Bytes pile up until a `\r` or
// `\n`, so a chunk boundary never splits a character. A `\r` not followed by `\n` in the same read sends what was
// drawn so far as `Progress` (the end of the read is the `None` after the bytes); a `\n` in the next read (CRLF split
// across reads) sends that text as the line.
fn stream(
    mut pipe: impl Read + Send + 'static,
    send: impl Fn(Vec<Event>) + Send + 'static,
    wrap: fn(String) -> Event,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let (mut pending, mut drawn, mut carriage, mut chunk) = (Vec::new(), None, false, [0; 8192]);
        while let Ok(read @ 1..) = pipe.read(&mut chunk) {
            let mut batch = Vec::new();
            for next in chunk[..read].iter().map(|&byte| Some(byte)).chain([None]) {
                if carriage && next != Some(b'\n') {
                    let text = String::from_utf8_lossy(&std::mem::take(&mut pending)).into_owned();
                    batch.push(Event::Progress { line: text.clone() });
                    (drawn, carriage) = (Some(text), false);
                }
                match next {
                    Some(b'\r') => {
                        carriage = true;
                        drawn = None;
                    }
                    Some(b'\n') => {
                        let text = drawn
                            .take()
                            .unwrap_or_else(|| String::from_utf8_lossy(&pending).into_owned());
                        pending.clear();
                        carriage = false;
                        batch.push(wrap(text));
                    }
                    Some(byte) => {
                        pending.push(byte);
                        drawn = None;
                    }
                    None => {}
                }
            }
            if !batch.is_empty() {
                send(batch);
            }
        }
        if !pending.is_empty() {
            send(vec![wrap(String::from_utf8_lossy(&pending).into_owned())]);
        }
    })
}

#[cfg(test)]
#[path = "runner_tests.rs"]
mod tests;
