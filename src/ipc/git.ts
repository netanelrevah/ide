/* Typed wrappers for src-tauri/src/ipc/git.rs, same names as the Rust commands: one git operation each. */
import { invoke } from "@tauri-apps/api/core";
import { call } from "./runner";

/** Lets the window work in `checkout` (one of `cwd`'s worktrees, as git writes it) as in its project. */
export const open_checkout = (cwd: string, checkout: string) => invoke<void>("open_checkout", { cwd, checkout });

export const call_git_status = call("call_git_status");
export const call_git_diff_numstat = (staged: boolean) => call("call_git_diff_numstat", { staged });
/** The branch's own commits: HEAD against where the branch left its base (git.rs `read_branch_base`), HEAD when it has none. */
export const call_git_diff_base = (path: string) => call("call_git_diff_base", { path });
/** The uncommitted edits: the worktree against HEAD. */
export const call_git_diff_head = (path: string) => call("call_git_diff_head", { path });
/** Fails for a file not in the index. */
export const call_git_ls_files = (path: string) => call("call_git_ls_files", { path });
/** The file at the branch's base, as `call_git_diff_base`; `path`: project-relative, "/"-separated. */
export const call_git_show_base = (path: string) => call("call_git_show_base", { path });
/** The file at HEAD, as `call_git_diff_head`; `path` as `call_git_show_base`'s. */
export const call_git_show_head = (path: string) => call("call_git_show_head", { path });
/** `path`: project-relative, "." for the project; each commit's `hash NUL author NUL time NUL subject` line, then its files. */
export const call_git_last_commits = (path: string) => call("call_git_last_commits", { path });
export const call_git_check_ignore = (paths: string[]) => call("call_git_check_ignore", { paths });
export const call_git_init = call("call_git_init");
/** `path: null`: everything. */
export const call_git_add = (path: string | null) => call("call_git_add", { path });
/** `path: null`: everything. */
export const call_git_reset = (path: string | null) => call("call_git_reset", { path });
/** Commits what's staged. */
export const call_git_commit = (message: string) => call("call_git_commit", { message });
/** `hash<TAB>age<TAB>message` lines, newest first. */
export const call_git_stash_list = call("call_git_stash_list");
/** `message: null`: git's own. */
export const call_git_stash_push = (message: string | null, untracked: boolean) =>
  call("call_git_stash_push", { message, untracked });
/* `index`: `stash@{index}`, which moves as stashes come and go: check it holds the stash meant (context.tsx). */
export const call_git_stash_show = (index: number) => call("call_git_stash_show", { index });
export const call_git_stash_apply = (index: number) => call("call_git_stash_apply", { index });
export const call_git_stash_pop = (index: number) => call("call_git_stash_pop", { index });
export const call_git_stash_drop = (index: number) => call("call_git_stash_drop", { index });
/** The local or the `remote` branches: `*` or space, full ref name, ahead / behind tab-separated lines: parseBranches
    reads them. */
export const call_git_branch_list = (remote: boolean) => call("call_git_branch_list", { remote });
/** `track`: `branch` is a remote one, and a local one that follows it is made. Git refuses with changes in the way. */
export const call_git_switch = (branch: string, track: boolean) => call("call_git_switch", { branch, track });
/** Pushes the checked-out branch; `force` only if the remote still holds what was last fetched. */
export const call_git_push = (force: boolean) => call("call_git_push", { force });
/** `git worktree list --porcelain`: parseWorktrees reads it. */
export const call_git_worktree_list = call("call_git_worktree_list");
/** A new checkout at `path` on a new branch from HEAD. */
export const call_git_worktree_add = (path: string, branch: string) => call("call_git_worktree_add", { path, branch });
/** Refused for a checkout with changes unless `force`, which loses them. */
export const call_git_worktree_remove = (path: string, force: boolean) =>
  call("call_git_worktree_remove", { path, force });
