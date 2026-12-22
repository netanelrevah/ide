// Watcher commands: the Context watches its project while it's mounted (see `crate::watcher`). Inline, so a watch and
// an unwatch run in the order sent. A watch is of one of the window's projects; an unwatch drops only the window's
// own watch, unchecked, since a closed tab's project has already left the window when its Context unmounts.
use super::caller::Caller;
use super::commands::{Commands, Project};
use crate::watcher::Watchers;
use std::convert::Infallible;
use tauri::Manager;

pub fn add(commands: Commands) -> Commands {
    commands.add_inline("watch", watch).add_inline("unwatch", unwatch)
}

fn watch(caller: Caller, Project { cwd }: Project) -> Result<(), String> {
    caller.check_project(&cwd)?;
    caller
        .app
        .state::<Watchers>()
        .watch(caller.app.clone(), &caller.label, cwd)
        .map_err(|e| e.to_string())
}

fn unwatch(caller: Caller, Project { cwd }: Project) -> Result<(), Infallible> {
    caller.app.state::<Watchers>().unwatch(&caller.label, &cwd);
    Ok(())
}
