// Git commands, one per operation the IDE uses: the webview sends the paths, Rust builds and runs git (git.rs).
use super::caller::Caller;
use super::commands::{Commands, Project};
use super::runner::Run;
use crate::git::{
    Operation, Repository, build_abort_pipeline, build_add_pipeline, build_branch_create_pipeline,
    build_branch_delete_pipeline, build_branch_list_pipeline, build_check_ignore_pipeline, build_commit_pipeline,
    build_compare_pipeline, build_diff_numstat_pipeline, build_diff_pipeline, build_fetch_commits_pipeline,
    build_fetch_pipeline, build_hash_pipeline, build_init_pipeline, build_last_commits_pipeline,
    build_ls_files_pipeline, build_parents_pipeline, build_pull_pipeline, build_push_pipeline,
    build_remote_branch_delete_pipeline, build_reset_pipeline, build_restore_pipeline, build_show_base_pipeline,
    build_stash_list_pipeline, build_stash_pipeline, build_stash_push_pipeline, build_status_pipeline,
    build_switch_pipeline, build_worktree_add_detached_pipeline, build_worktree_add_pipeline,
    build_worktree_list_pipeline, build_worktree_remove_pipeline, check_hash,
};
use crate::github::{
    PullRequests, build_branch_pull_request_list_pipeline, build_pull_request_base_pipeline,
    build_pull_request_checkout_pipeline, build_pull_request_create_pipeline, build_pull_request_list_pipeline,
};
use serde::Deserialize;
use serde::de::IgnoredAny;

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
                let repository = Repository::new(cwd);
                build_diff_pipeline(&[&repository.read_branch_base(), &repository.read_head()], &path)
            })
        })
        .add("call_git_diff_head", |caller, run: Run<File>| {
            run.start(caller, |cwd, File { path }| {
                build_diff_pipeline(&[&Repository::new(cwd).read_head()], &path)
            })
        })
        .add("call_git_ls_files", |caller, run: Run<File>| {
            run.start(caller, |_, File { path }| build_ls_files_pipeline(&path))
        })
        .add("call_git_show_base", |caller, run: Run<File>| {
            run.start(caller, |cwd, File { path }| {
                build_show_base_pipeline(&Repository::new(cwd).read_branch_base(), &path)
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
            run.start(caller, |_, Commit { message, amend }| {
                build_commit_pipeline(message.as_deref(), amend)
            })
        })
        .add("call_git_restore", |caller, run: Run<File>| {
            run.start(caller, |_, File { path }| build_restore_pipeline(&path))
        })
        .add("call_git_abort", |caller, run: Run<Abort>| {
            run.start(caller, |_, Abort { operation }| build_abort_pipeline(operation))
        })
        .add("read_git_operation", |caller, Project { cwd }: Project| {
            caller.check_project(&cwd)?;
            Ok::<_, String>(Repository::new(cwd).read_operation())
        })
        .add("call_git_stash_list", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_stash_list_pipeline())
        })
        .add("call_git_stash_push", |caller, run: Run<Stash>| {
            run.start(caller, |_, Stash { message, untracked }| {
                build_stash_push_pipeline(message.as_deref(), untracked)
            })
        })
        .add("call_git_parents", |caller, run: Run<Hash>| {
            run.start_with_input(caller, |_, Hash { hash }| {
                Ok((build_parents_pipeline(check_hash(&hash)?), None))
            })
        })
        .add("call_git_stash_apply", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| build_stash_pipeline("apply", index))
        })
        .add("call_git_stash_pop", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| build_stash_pipeline("pop", index))
        })
        .add("call_git_stash_drop", |caller, run: Run<Stashed>| {
            run.start(caller, |_, Stashed { index }| build_stash_pipeline("drop", index))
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
        .add("call_git_fetch", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_fetch_pipeline())
        })
        .add("call_git_pull", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_pull_pipeline())
        })
        .add("call_git_branch_create", |caller, run: Run<NewBranch>| {
            run.start(caller, |_, NewBranch { branch, start }| {
                build_branch_create_pipeline(&branch, start.as_deref())
            })
        })
        .add("call_git_branch_delete", |caller, run: Run<BranchRemoval>| {
            run.start(caller, |_, BranchRemoval { branch, force }| {
                build_branch_delete_pipeline(&branch, force)
            })
        })
        .add("call_git_remote_branch_delete", |caller, run: Run<Branch>| {
            run.start(caller, |_, Branch { branch }| {
                build_remote_branch_delete_pipeline(&branch)
            })
        })
        .add("call_git_compare_base", |caller, run: Run<Comparison>| {
            run.start_with_input(caller, |cwd, Comparison { against, head }| {
                let head = head.as_deref().map(check_hash).transpose()?.unwrap_or("HEAD");
                let base = Repository::new(cwd).read_compare_base(against.as_deref(), head)?;
                Ok((build_hash_pipeline(&base), None))
            })
        })
        .add("call_git_compare", |caller, run: Run<Range>| {
            run.start_with_input(caller, |_, Range { base, head }| {
                let head = head.as_deref().map(check_hash).transpose()?;
                Ok((build_compare_pipeline(check_hash(&base)?, head), None))
            })
        })
        .add("call_git_show_commit", |caller, run: Run<Committed>| {
            run.start_with_input(caller, |_, Committed { hash, path }| {
                Ok((build_show_base_pipeline(check_hash(&hash)?, &path), None))
            })
        })
        .add("call_git_fetch_commits", |caller, run: Run<Hashes>| {
            run.start_with_input(caller, |_, Hashes { hashes }| {
                let hashes = hashes
                    .iter()
                    .map(|hash| check_hash(hash))
                    .collect::<Result<Vec<_>, _>>()?;
                Ok((build_fetch_commits_pipeline(&hashes), None))
            })
        })
        .add("call_gh_pull_request_list", |caller, run: Run<Group>| {
            run.start(caller, |_, Group { group }| build_pull_request_list_pipeline(group))
        })
        .add("call_gh_branch_pull_request_list", |caller, run: Run<Branch>| {
            run.start(caller, |_, Branch { branch }| {
                build_branch_pull_request_list_pipeline(&branch)
            })
        })
        .add("call_gh_pull_request_create", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_pull_request_create_pipeline())
        })
        .add("call_gh_pull_request_base", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_pull_request_base_pipeline())
        })
        .add("call_gh_pull_request_checkout", |caller, run: Run<PullRequest>| {
            run.start(caller, |_, PullRequest { number }| {
                build_pull_request_checkout_pipeline(number)
            })
        })
        .add("call_git_worktree_list", |caller, run: Run<IgnoredAny>| {
            run.start(caller, |_, _| build_worktree_list_pipeline())
        })
        .add("call_git_worktree_add", |caller, run: Run<NewWorktree>| {
            run.start(caller, |_, NewWorktree { path, branch }| {
                build_worktree_add_pipeline(&path, &branch)
            })
        })
        .add("call_git_worktree_add_detached", |caller, run: Run<Committed>| {
            run.start_with_input(caller, |_, Committed { hash, path }| {
                Ok((build_worktree_add_detached_pipeline(&path, check_hash(&hash)?), None))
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
    message: Option<String>,
    amend: bool,
}

#[derive(Deserialize)]
struct Abort {
    operation: Operation,
}

#[derive(Deserialize)]
struct Hash {
    hash: String,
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
struct NewBranch {
    branch: String,
    start: Option<String>,
}

#[derive(Deserialize)]
struct BranchRemoval {
    branch: String,
    force: bool,
}

#[derive(Deserialize)]
struct Branch {
    branch: String,
}

/// `against`: a branch or a hash, the branch's own base when none; `head`: a hash, HEAD when none.
#[derive(Deserialize)]
struct Comparison {
    against: Option<String>,
    head: Option<String>,
}

/// Two hashes; the worktree when no `head`.
#[derive(Deserialize)]
struct Range {
    base: String,
    head: Option<String>,
}

#[derive(Deserialize)]
struct Committed {
    hash: String,
    path: String,
}

#[derive(Deserialize)]
struct Hashes {
    hashes: Vec<String>,
}

#[derive(Deserialize)]
struct Group {
    group: PullRequests,
}

#[derive(Deserialize)]
struct PullRequest {
    number: u32,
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
    if !Repository::new(&cwd).read_worktree_paths().contains(&checkout) {
        return Err(format!("{checkout}: not a worktree of {cwd}"));
    }
    caller.app.windows.open_checkout(&cwd, checkout);
    Ok(())
}
