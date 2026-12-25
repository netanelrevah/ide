use crate::runner::{fresh_environment, on_path, spawn};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};

const STDERR_LINES_KEPT: usize = 200;

#[derive(Clone, Default)]
pub struct LanguageServers(Arc<Mutex<HashMap<u32, LanguageServer>>>);

struct LanguageServer {
    window: String,
    project: String,
    child: Option<Child>,
    messages: Sender<String>,
    stderr: Arc<Mutex<VecDeque<String>>>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event {
    Message { body: String },
    Exit { code: Option<i32> },
}

pub struct ServerCommand {
    pub argv: &'static [&'static str],
    pub install: &'static str,
}

pub fn server_command(language: &str) -> Option<ServerCommand> {
    let (argv, install): (&'static [&'static str], _) = match language {
        "python" => (&["uv", "run", "ty", "server"], "uv add --dev ty"),
        "rust" => (&["rust-analyzer"], "rustup component add rust-analyzer"),
        "go" => (&["gopls"], "go install golang.org/x/tools/gopls@latest"),
        _ => return None,
    };
    Some(ServerCommand { argv, install })
}

/// A project's settings for one language's server, kept in the app data folder (`language-servers.json`, project →
/// language → settings). An empty `command` or no `options` mean the defaults.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub disabled: bool,
    pub command: Vec<String>,
    pub environment: HashMap<String, String>,
    /// Sent unchanged as `initializationOptions`.
    pub options: Option<serde_json::Value>,
}

impl Settings {
    /// gopls on a huge monorepo needs its work cut down; the others have no defaults.
    pub fn with_defaults(mut self, language: &str) -> Settings {
        if self.command.is_empty() {
            self.command = server_command(language)
                .map(|command| command.argv.iter().map(|a| a.to_string()).collect())
                .unwrap_or_default();
        }
        if self.options.is_none() && language == "go" {
            self.options = Some(serde_json::json!({
                "directoryFilters": ["-**/node_modules", "-**/vendor"],
                "diagnosticsDelay": "2s",
            }));
        }
        self
    }

    /// Fails on a file it can't read or parse: a save over it would lose every project's settings.
    fn read_all(file: &Path) -> Result<HashMap<String, HashMap<String, Settings>>, String> {
        match std::fs::read_to_string(file) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{}: {e}", file.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
            Err(e) => Err(format!("{}: {e}", file.display())),
        }
    }

    pub fn load(file: &Path, project: &str, language: &str) -> Result<Settings, String> {
        Ok(Settings::read_all(file)?
            .remove(project)
            .and_then(|mut languages| languages.remove(language))
            .unwrap_or_default())
    }

    /// What equals the defaults is left out, so the project gets the defaults' later changes.
    pub fn save(mut self, file: &Path, project: &str, language: &str) -> Result<(), String> {
        server_command(language).ok_or_else(|| format!("no language server for {language}"))?;
        let defaults = Settings::default().with_defaults(language);
        if self.command == defaults.command {
            self.command.clear();
        }
        if self.options == defaults.options {
            self.options = None;
        }
        let mut all = Settings::read_all(file)?;
        all.entry(project.into()).or_default().insert(language.into(), self);
        let write = || -> std::io::Result<()> {
            std::fs::create_dir_all(file.parent().expect("file in app data dir"))?;
            std::fs::write(file, serde_json::to_string_pretty(&all)?)
        };
        write().map_err(|e| e.to_string())
    }
}

pub fn read_frame(reader: &mut impl BufRead) -> std::io::Result<Option<Vec<u8>>> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return match length {
                None => Ok(None),
                Some(_) => Err(std::io::ErrorKind::UnexpectedEof.into()),
            };
        }
        let header = line.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            length = Some(value.trim().parse::<usize>().map_err(std::io::Error::other)?);
        }
    }
    let mut body = vec![0; length.ok_or_else(|| std::io::Error::other("no Content-Length"))?];
    reader.read_exact(&mut body)?;
    Ok(Some(body))
}

pub fn write_frame(writer: &mut impl Write, body: &[u8]) -> std::io::Result<()> {
    write!(writer, "Content-Length: {}\r\n\r\n", body.len())?;
    writer.write_all(body)?;
    writer.flush()
}

impl LanguageServers {
    pub fn start(
        &self,
        window: &str,
        project: &str,
        checkout: &str,
        language: &str,
        settings: Settings,
        send: impl Fn(Event) + Send + 'static,
    ) -> Result<u32, String> {
        let command = server_command(language).ok_or_else(|| format!("no language server for {language}"))?;
        let Settings {
            disabled,
            command: argv,
            environment,
            ..
        } = settings.with_defaults(language);
        if disabled {
            return Err(format!("the {language} server is off for this project"));
        }
        if !on_path(&argv[0]) {
            let default = argv == command.argv;
            return Err(format!(
                "{} is not on PATH{}",
                argv[0],
                if default {
                    format!(": {}", command.install)
                } else {
                    String::new()
                }
            ));
        }
        let mut child = spawn(&argv, checkout, &fresh_environment(), &environment, Stdio::piped())
            .map_err(|e| format!("{argv:?}: {e}"))?;
        let id = child.id();
        let (mut stdin, stdout, stderr) = (
            child.stdin.take().expect("piped"),
            child.stdout.take().expect("piped"),
            child.stderr.take().expect("piped"),
        );
        let (messages, outgoing) = channel::<String>();
        std::thread::spawn(move || {
            for message in outgoing {
                if write_frame(&mut stdin, message.as_bytes()).is_err() {
                    break;
                }
            }
        });
        let lines = Arc::new(Mutex::new(VecDeque::new()));
        let kept = lines.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).split(b'\n').map_while(Result::ok) {
                let mut kept = kept.lock().unwrap();
                if kept.len() == STDERR_LINES_KEPT {
                    kept.pop_front();
                }
                kept.push_back(String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(&line)).into_owned());
            }
        });
        self.0.lock().unwrap().insert(
            id,
            LanguageServer {
                window: window.into(),
                project: project.into(),
                child: Some(child),
                messages,
                stderr: lines,
            },
        );
        let servers = self.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while let Ok(Some(body)) = read_frame(&mut reader) {
                send(Event::Message {
                    body: String::from_utf8_lossy(&body).into_owned(),
                });
            }
            let child = servers
                .0
                .lock()
                .unwrap()
                .get_mut(&id)
                .and_then(|server| server.child.take());
            let code = child
                .and_then(|mut child| child.wait().ok())
                .and_then(|status| status.code());
            send(Event::Exit { code });
        });
        Ok(id)
    }

    pub fn write(&self, id: u32, message: String) -> Result<(), String> {
        let servers = self.0.lock().unwrap();
        let server = servers
            .get(&id)
            .ok_or_else(|| format!("language server {id} is gone"))?;
        server
            .messages
            .send(message)
            .map_err(|_| format!("language server {id} exited"))
    }

    pub fn stderr(&self, id: u32) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .get(&id)
            .map(|server| server.stderr.lock().unwrap().iter().cloned().collect())
            .unwrap_or_default()
    }

    fn stop_where(&self, stopped: impl Fn(u32, &LanguageServer) -> bool) {
        let mut servers = self.0.lock().unwrap();
        let ids: Vec<u32> = servers
            .iter()
            .filter(|(id, server)| stopped(**id, server))
            .map(|(id, _)| *id)
            .collect();
        let children: Vec<Child> = ids.iter().filter_map(|id| servers.remove(id)?.child).collect();
        drop(servers);
        for mut child in children {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub fn stop(&self, id: u32) {
        self.stop_where(|server_id, _| server_id == id);
    }

    pub fn stop_project(&self, window: &str, project: &str) {
        self.stop_where(|_, server| server.window == window && server.project == project);
    }

    pub fn stop_window(&self, window: &str) {
        self.stop_where(|_, server| server.window == window);
    }

    pub fn kill_all(&self) {
        self.stop_where(|_, _| true);
    }
}

#[cfg(test)]
#[path = "language_servers_tests.rs"]
mod tests;
