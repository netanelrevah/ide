// The registry each command is added to once, by name, and that every transport dispatches through: Tauri's invoke
// handler, and a browser tab's socket. A command takes its caller and one struct of its arguments, parsed from the
// page's JSON, and answers JSON or an error's text.
use super::caller::Caller;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fmt::Display;
use std::future::Future;
use std::pin::Pin;
use tauri::ipc::{Invoke, InvokeBody, InvokeError, InvokeResponseBody};

pub type Answer = Result<Value, String>;

/// Project folder `cwd`: the arguments of a command that only names one.
#[derive(Deserialize)]
pub struct Project {
    pub cwd: String,
}

/// A run, a shell or a server: the arguments of a command that only names one.
#[derive(Deserialize)]
pub struct Id<T> {
    pub id: T,
}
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

#[derive(Default)]
pub struct Commands(HashMap<&'static str, Command>);

impl Commands {
    /// A sync command, run on the async runtime as Tauri's `#[command(async)]` does.
    pub fn add<A, R, E>(
        self,
        name: &'static str,
        command: impl Fn(Caller, A) -> Result<R, E> + Copy + Send + Sync + 'static,
    ) -> Self
    where
        A: DeserializeOwned + Send + 'static,
        R: Serialize + 'static,
        E: Display + 'static,
    {
        self.insert(
            name,
            Command::Spawned(Box::new(move |caller, arguments| {
                Box::pin(async move { answer(command(caller, parse(arguments)?)) })
            })),
        )
    }

    pub fn add_async<A, R, E, F>(
        self,
        name: &'static str,
        command: impl Fn(Caller, A) -> F + Copy + Send + Sync + 'static,
    ) -> Self
    where
        A: DeserializeOwned + Send + 'static,
        R: Serialize + 'static,
        E: Display + 'static,
        F: Future<Output = Result<R, E>> + Send + 'static,
    {
        self.insert(
            name,
            Command::Spawned(Box::new(move |caller, arguments| {
                Box::pin(async move { answer(command(caller, parse(arguments)?).await) })
            })),
        )
    }

    /// A command run where it's called, before the next one: a terminal's keystrokes keep their order.
    pub fn add_inline<A, R, E>(
        self,
        name: &'static str,
        command: impl Fn(Caller, A) -> Result<R, E> + Send + Sync + 'static,
    ) -> Self
    where
        A: DeserializeOwned + 'static,
        R: Serialize + 'static,
        E: Display + 'static,
    {
        self.insert(
            name,
            Command::Inline(Box::new(move |caller, arguments| {
                answer(command(caller, parse(arguments)?))
            })),
        )
    }

    fn insert(mut self, name: &'static str, command: Command) -> Self {
        self.0.insert(name, command);
        self
    }

    /// Calls command `name`; None when there's no such command.
    pub fn call(&self, name: &str, caller: Caller, arguments: Value) -> Option<Reply> {
        Some(match self.0.get(name)? {
            Command::Spawned(command) => Reply::Pending(command(caller, arguments)),
            Command::Inline(command) => Reply::Ready(command(caller, arguments)),
        })
    }

    /// Answers a window's `invoke` when its command is here, else hands it back.
    pub fn dispatch(&self, invoke: Invoke) -> Option<Invoke> {
        if !self.0.contains_key(invoke.message.command()) {
            return Some(invoke);
        }
        let caller = Caller::from_webview(invoke.message.webview_ref());
        let InvokeBody::Json(arguments) = invoke.message.payload() else {
            invoke.resolver.reject("a command's arguments are JSON");
            return None;
        };
        match self.call(invoke.message.command(), caller, arguments.clone())? {
            Reply::Pending(task) => invoke.resolver.respond_async_serialized(async move {
                task.await
                    .map(|value| InvokeResponseBody::Json(value.to_string()))
                    .map_err(InvokeError::from)
            }),
            Reply::Ready(answer) => invoke.resolver.respond(answer.map_err(InvokeError::from)),
        }
        None
    }
}

fn parse<A: DeserializeOwned>(arguments: Value) -> Result<A, String> {
    serde_json::from_value(arguments).map_err(|error| format!("invalid arguments: {error}"))
}

fn answer<R: Serialize, E: Display>(result: Result<R, E>) -> Answer {
    serde_json::to_value(result.map_err(|error| error.to_string())?).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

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
        assert_eq!(answer(Ok::<_, String>(Some("1.2.0"))), Ok(serde_json::json!("1.2.0")));
        assert_eq!(
            answer(Err::<(), _>("A dev build doesn't update")),
            Err("A dev build doesn't update".to_owned())
        );
    }
}
