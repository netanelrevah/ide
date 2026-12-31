// Watcher commands: the Context watches its project while it's mounted (see `crate::watcher`). Inline, so a watch and
// an unwatch run in the order sent; a watch's slow start runs on its own thread. A watch is of one of the window's
// projects; an unwatch drops only the window's own watch, unchecked, since a closed tab's project has already left the
// window when its Context unmounts.
use super::caller::Caller;
use ide_macros::command;
use std::convert::Infallible;

#[command(inline)]
fn watch(caller: Caller, #[project] cwd: String) -> Result<(), Infallible> {
    caller.app.watchers.watch(&caller.app, &caller.label, cwd);
    Ok(())
}

#[command(inline)]
fn unwatch(caller: Caller, #[project(unchecked)] cwd: String) -> Result<(), Infallible> {
    caller.app.watchers.unwatch(&caller.label, &cwd);
    Ok(())
}
