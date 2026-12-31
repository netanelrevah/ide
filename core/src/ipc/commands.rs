// The registry each command is added to once, by name, and that every transport dispatches through: the desktop app's
// Tauri invoke handler, and a browser tab's socket. A command takes its caller and one struct of its arguments, parsed
// from the page's JSON, and answers JSON or an error's text.
use super::caller::Caller;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

pub type Answer = Result<Value, String>;

pub type Task = Pin<Box<dyn Future<Output = Answer> + Send>>;

/// A call's answer: here now (an inline command, or arguments that don't parse), or the spawned command's task.
pub enum Reply {
    Ready(Answer),
    Pending(Task),
}

enum Command {
    Spawned(Box<dyn Fn(Caller, Value) -> Task + Send + Sync>),
    Inline(Box<dyn Fn(Caller, Value) -> Answer + Send + Sync>),
}

/// Adds one command: what `#[command]` and `#[call]` (ide-macros) leave in the program's list for each function.
pub struct Registration {
    /// The crate it's in: the desktop app's are not for `ide server run`, though its program has both.
    pub package: &'static str,
    pub add: fn(Commands) -> Commands,
}

inventory::collect!(Registration);

#[derive(Default)]
pub struct Commands(HashMap<&'static str, Command>);

impl Commands {
    /// Adds every command of crate `package`.
    pub fn collect(self, package: &str) -> Self {
        inventory::iter::<Registration>
            .into_iter()
            .filter(|registration| registration.package == package)
            .fold(self, |commands, registration| (registration.add)(commands))
    }

    /// A sync command, run on the async runtime as Tauri's `#[command(async)]` does.
    pub fn add<A, R>(
        self,
        name: &'static str,
        command: impl Fn(Caller, A) -> Result<R, String> + Copy + Send + Sync + 'static,
    ) -> Self
    where
        A: DeserializeOwned + Send + 'static,
        R: Serialize + 'static,
    {
        self.insert(
            name,
            Command::Spawned(Box::new(move |caller, arguments| {
                Box::pin(async move { answer(command(caller, parse(arguments)?)) })
            })),
        )
    }

    pub fn add_async<A, R, F>(
        self,
        name: &'static str,
        command: impl Fn(Caller, A) -> F + Copy + Send + Sync + 'static,
    ) -> Self
    where
        A: DeserializeOwned + Send + 'static,
        R: Serialize + 'static,
        F: Future<Output = Result<R, String>> + Send + 'static,
    {
        self.insert(
            name,
            Command::Spawned(Box::new(move |caller, arguments| {
                Box::pin(async move { answer(command(caller, parse(arguments)?).await) })
            })),
        )
    }

    /// A command run where it's called, before the next one: a terminal's keystrokes keep their order.
    pub fn add_inline<A, R>(
        self,
        name: &'static str,
        command: impl Fn(Caller, A) -> Result<R, String> + Send + Sync + 'static,
    ) -> Self
    where
        A: DeserializeOwned + 'static,
        R: Serialize + 'static,
    {
        self.insert(
            name,
            Command::Inline(Box::new(move |caller, arguments| {
                answer(command(caller, parse(arguments)?))
            })),
        )
    }

    fn insert(mut self, name: &'static str, command: Command) -> Self {
        assert!(self.0.insert(name, command).is_none(), "command {name} is added twice");
        self
    }

    /// Calls command `name`; None when there's no such command.
    pub fn call(&self, name: &str, caller: Caller, arguments: Value) -> Option<Reply> {
        Some(match self.0.get(name)? {
            Command::Spawned(command) => Reply::Pending(command(caller, arguments)),
            Command::Inline(command) => Reply::Ready(command(caller, arguments)),
        })
    }

    pub fn contains(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }
}

fn parse<A: DeserializeOwned>(arguments: Value) -> Result<A, String> {
    serde_json::from_value(arguments).map_err(|error| format!("invalid arguments: {error}"))
}

fn answer<R: Serialize>(result: Result<R, String>) -> Answer {
    serde_json::to_value(result?).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::App;
    use crate::webapp_server::Sockets;
    use serde::Deserialize;
    use serde_json::json;
    use std::sync::Arc;

    #[tokio::test]
    async fn refuses_a_project_that_is_not_the_callers() {
        let data = std::env::temp_dir().join("ide-commands-refuse-a-project");
        let app = Arc::new(App::new(Arc::new(Sockets::default()), data).unwrap());
        app.windows
            .0
            .lock()
            .unwrap()
            .insert("window".into(), vec!["C:/project".into()]);
        let commands = crate::ipc::commands();
        let call = async |name: &str, arguments: Value| {
            let label = "window".to_owned();
            match commands
                .call(
                    name,
                    Caller {
                        label,
                        app: app.clone(),
                    },
                    arguments,
                )
                .unwrap()
            {
                Reply::Ready(answer) => answer,
                Reply::Pending(task) => task.await,
            }
        };
        let refused = Err("C:/other: not a project of this window".to_owned());
        let shell = json!({
            "cwd": "C:/other", "checkout": "C:/other", "startIn": null, "cols": 80, "rows": 24,
            "shellKey": "00000000-0000-4000-8000-000000000000", "events": "__CHANNEL__:1",
        });
        assert_eq!(call("open_terminal", shell).await, refused);
        assert_eq!(call("project_terminals", json!({"cwd": "C:/other"})).await, refused);
        assert_eq!(call("watch", json!({"cwd": "C:/other"})).await, refused);
        assert_eq!(
            call("missing_files", json!({"root": "C:/other", "paths": []})).await,
            refused
        );
        assert_eq!(
            call("missing_files", json!({"root": "C:/project", "paths": []})).await,
            Ok(json!([]))
        );
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Arguments {
        new_window: bool,
    }

    #[test]
    fn parses_the_pages_camel_case_arguments() {
        let arguments: Arguments = parse(serde_json::json!({ "newWindow": true })).unwrap();
        assert!(arguments.new_window);
        assert!(parse::<Arguments>(serde_json::json!({ "new_window": true })).is_err());
    }

    #[test]
    fn answers_a_value_or_the_errors_text() {
        assert_eq!(answer(Ok(Some("1.2.0"))), Ok(json!("1.2.0")));
        let failure = "A dev build doesn't update".to_owned();
        assert_eq!(answer(Err::<(), _>(failure.clone())), Err(failure));
    }
}
