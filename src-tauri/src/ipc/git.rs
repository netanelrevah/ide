// Git commands, one per operation the IDE uses: the webview sends the paths, Rust builds and runs git (git.rs).
use super::caller::Caller;
use super::commands::Commands;
use super::runner::Run;
use crate::git::{
    build_add_pipeline, build_branch_list_pipeline, build_check_ignore_pipeline, build_commit_pipeline,
    build_diff_numstat_pipeline, build_diff_pipeline, build_init_pipeline, build_last_commits_pipeline,
    build_ls_files_pipeline, build_push_pipeline, build_reset_pipeline, build_show_base_pipeline,
    build_stash_list_pipeline, build_stash_pipeline, build_stash_push_pipeline, build_status_pipeline,
    build_switch_pipeline, build_worktree_add_pipeline, build_worktree_list_pipeline, build_worktree_remove_pipeline,
    read_branch_base, read_head, read_worktree_paths,
};
use crate::tray;
use serde::Deserialize;
use serde::de::IgnoredAny;
use std::path::Path;
use tauri::Manager;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("call_git_status", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_status_pipeline())
        })
        .add("call_git_diff_numstat", |caller, run: Run<Staged>| {
            run.start(caller, |_, Staged { staged }| build_diff_numstat_pipeline(staged))
        })
        .add("call_git_diff_base", |caller, run: Run<File>| {
            run.start(caller, |cwd, File { path }| {
                let cwd = Path::new(cwd);
                build_diff_pipeline(&[&read_branch_base(cwd), &read_head(cwd)], &path)
            })
        })
        .add("call_git_diff_head", |caller, run: Run<File>| {
            run.start(caller, |cwd, File { path }| {
                build_diff_pipeline(&[&read_head(Path::new(cwd))], &path)
            })
        })
        .add("call_git_ls_files", |caller, run: Run<File>| {
            run.start(caller, |_, File { path }| build_ls_files_pipeline(&path))
        })
        .add("call_git_show_base", |caller, run: Run<File>| {
            run.start(caller, |cwd, File { path }| {
                build_show_base_pipeline(&read_branch_base(Path::new(cwd)), &path)
            })
        })
        .add("call_git_show_head", |caller, run: Run<File>| {
            run.start(caller, |_, File { path }| build_show_base_pipeline("HEAD", &path))
        })
        .add("call_git_last_commits", |caller, run: Run<File>| {
            run.start(caller, |_, File { path }| build_last_commits_pipeline(&path))
        })
        .add("call_git_check_ignore", |caller, run: Run<Files>| {
            run.start_with_input(caller, |_, Files { paths }| {
                Ok((build_check_ignore_pipeline(), Some(paths.join("\n").into_bytes())))
            })
        })
        .add("call_git_init", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_init_pipeline())
        })
        .add("call_git_add", |caller, run: Run<Maybe>| {
            run.start(caller, |_, Maybe { path }| build_add_pipeline(path.as_deref()))
        })
        .add("call_git_reset", |caller, run: Run<Maybe>| {
            run.start(caller, |_, Maybe { path }| build_reset_pipeline(path.as_deref()))
        })
        .add("call_git_commit", |caller, run: Run<Commit>| {
            run.start(caller, |_, Commit { message }| build_commit_pipeline(&message))
        })
        .add("call_git_stash_list", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_stash_list_pipeline())
        })
        .add("call_git_stash_push", |caller, run: Run<Stash>| {
            run.start(caller, |_, Stash { message, untracked }| {
                build_stash_push_pipeline(message.as_deref(), untracked)
            })
        })
        .add("call_git_stash_show", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| {
                build_stash_pipeline(&["show", "--patch", "--include-untracked"], index)
            })
        })
        .add("call_git_stash_apply", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| build_stash_pipeline(&["apply"], index))
        })
        .add("call_git_stash_pop", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| build_stash_pipeline(&["pop"], index))
        })
        .add("call_git_stash_drop", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| build_stash_pipeline(&["drop"], index))
        })
        .add("call_git_branch_list", |caller, run: Run<Branches>| {
            run.start(caller, |_, Branches { remote }| build_branch_list_pipeline(remote))
        })
        .add("call_git_switch", |caller, run: Run<Switch>| {
            run.start(caller, |_, Switch { branch, track }| {
                build_switch_pipeline(&branch, track)
            })
        })
        .add("call_git_push", |caller, run: Run<Push>| {
            run.start(caller, |_, Push { force }| build_push_pipeline(force))
        })
        .add("call_git_worktree_list", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_worktree_list_pipeline())
        })
        .add("call_git_worktree_add", |caller, run: Run<NewWorktree>| {
            run.start(caller, |_, NewWorktree { path, branch }| {
                build_worktree_add_pipeline(&path, &branch)
            })
        })
        .add("call_git_worktree_remove", |caller, run: Run<Removal>| {
            run.start(caller, |_, Removal { path, force }| {
                build_worktree_remove_pipeline(&path, force)
            })
        })
        .add("open_checkout", open_checkout)
}

#[derive(Deserialize)]
struct Staged {
    staged: bool,
}

#[derive(Deserialize)]
struct File {
    path: String,
}

#[derive(Deserialize)]
struct Files {
    paths: Vec<String>,
}

/// One path, or every change when none.
#[derive(Deserialize)]
struct Maybe {
    path: Option<String>,
}

#[derive(Deserialize)]
struct Commit {
    message: String,
}

#[derive(Deserialize)]
struct Stash {
    message: Option<String>,
    untracked: bool,
}

#[derive(Deserialize)]
struct Stashed {
    index: u32,
}

#[derive(Deserialize)]
struct Branches {
    remote: bool,
}

#[derive(Deserialize)]
struct Switch {
    branch: String,
    track: bool,
}

#[derive(Deserialize)]
struct Push {
    force: bool,
}

#[derive(Deserialize)]
struct NewWorktree {
    path: String,
    branch: String,
}

#[derive(Deserialize)]
struct Removal {
    path: String,
    force: bool,
}

#[derive(Deserialize)]
struct Checkout {
    cwd: String,
    checkout: String,
}

/// Lets the window work in `checkout` as in project `cwd` (files, git, the watcher): its editor's checkout. Taken only
/// when git lists it as one of the project's worktrees.
fn open_checkout(caller: Caller, Checkout { cwd, checkout }: Checkout) -> Result<(), String> {
    caller.check_project(&cwd)?;
    if !read_worktree_paths(Path::new(&cwd)).contains(&checkout) {
        return Err(format!("{checkout}: not a worktree of {cwd}"));
    }
    caller.app.state::<tray::Windows>().open_checkout(&cwd, checkout);
    Ok(())
}
