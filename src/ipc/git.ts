/* Typed wrappers for core/src/ipc/git.rs, same names as the Rust commands: one git operation each. */
import { invoke } from "@tauri-apps/api/core";
import { call } from "./runner";

/** Lets the window work in `checkout` (one of `cwd`'s worktrees, as git writes it) as in its project. */
export const open_checkout = (cwd: string, checkout: string) => invoke<void>("open_checkout", { cwd, checkout });

export const call_git_status = call("call_git_status");
export const call_git_diff_numstat = (staged: boolean) => call("call_git_diff_numstat", { staged });
/** The branch's own commits: HEAD against where the branch left its base (git.rs `read_branch_base`), HEAD when it has none. */
export const call_git_diff_base = (path: string) => call("call_git_diff_base", { path });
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
/** `amend`: into the last commit; `message: null` keeps that one's, or the one git wrote for a merge. */
export const call_git_commit = (message: string | null, amend: boolean) => call("call_git_commit", { message, amend });
/** Drops the file's unstaged changes; what's staged of it stays. */
export const call_git_restore = (path: string) => call("call_git_restore", { path });

/** What stopped halfway, on conflicts mostly. */
export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";
export const read_git_operation = (cwd: string) => invoke<GitOperation | null>("read_git_operation", { cwd });
export const call_git_abort = (operation: GitOperation) => call("call_git_abort", { operation });
/** `hash<TAB>age<TAB>message` lines, newest first. */
export const call_git_stash_list = call("call_git_stash_list");
/** `message: null`: git's own. */
export const call_git_stash_push = (message: string | null, untracked: boolean) =>
  call("call_git_stash_push", { message, untracked });
/** Prints the hashes of a commit's parents. A stash's: its base, its index, and its untracked files' commit if any. */
export const call_git_parents = (hash: string) => call("call_git_parents", { hash });
/* `index`: `stash@{index}`, which moves as stashes come and go: check it holds the stash meant (context.tsx). */
export const call_git_stash_apply = (index: number) => call("call_git_stash_apply", { index });
export const call_git_stash_pop = (index: number) => call("call_git_stash_pop", { index });
export const call_git_stash_drop = (index: number) => call("call_git_stash_drop", { index });
/** The local or the `remote` branches, the latest commit's first: `*` or space, full ref name, ahead / behind, last
    commit's time, tab-separated lines: parseBranches reads them. */
export const call_git_branch_list = (remote: boolean) => call("call_git_branch_list", { remote });
/** `track`: `branch` is a remote one, and a local one that follows it is made. Git refuses with changes in the way. */
export const call_git_switch = (branch: string, track: boolean) => call("call_git_switch", { branch, track });
/** Pushes the checked-out branch, setting its upstream when it has none; `force` only if the remote still holds what was last fetched. */
export const call_git_push = (force: boolean) => call("call_git_push", { force });
/** Every remote; the branches deleted there go from the list. */
export const call_git_fetch = call("call_git_fetch");
export const call_git_pull = call("call_git_pull");
/** Switches to the new `branch`, made from `start`, HEAD when null. */
export const call_git_branch_create = (branch: string, start: string | null) =>
  call("call_git_branch_create", { branch, start });
/** Refused for a branch not merged unless `force`, which loses its commits. */
export const call_git_branch_delete = (branch: string, force: boolean) =>
  call("call_git_branch_delete", { branch, force });
/** `branch`: with its remote, "origin/fix". */
export const call_git_remote_branch_delete = (branch: string) => call("call_git_remote_branch_delete", { branch });
/** Prints the hash of where `head` (a hash, HEAD when null) left `against` (a branch or a hash, the branch's own base
    when null). */
export const call_git_compare_base = (against: string | null, head: string | null) =>
  call("call_git_compare_base", { against, head });
/** The files changed from hash `base` to hash `head`, the worktree when null: parseComparison reads it. */
export const call_git_compare = (base: string, head: string | null) => call("call_git_compare", { base, head });
/** The file at a commit; `path` as `call_git_show_base`'s. */
export const call_git_show_commit = (hash: string, path: string) => call("call_git_show_commit", { hash, path });
/** Gets commits from origin with no branch made for them. */
export const call_git_fetch_commits = (hashes: string[]) => call("call_git_fetch_commits", { hashes });

export type PullRequestGroup = "review" | "assigned" | "mine" | "all";
/** The group's open pull requests, a JSON line each: parsePullRequests reads them. These run the user's `gh`. */
export const call_gh_pull_request_list = (group: PullRequestGroup) => call("call_gh_pull_request_list", { group });
/** The open pull requests that merge `branch`, as `call_gh_pull_request_list`. */
export const call_gh_branch_pull_request_list = (branch: string) =>
  call("call_gh_branch_pull_request_list", { branch });
/** Opens GitHub's page for a new pull request from the checked-out branch. */
export const call_gh_pull_request_create = call("call_gh_pull_request_create");
/** Prints the branch this branch's pull request goes into; fails when it has none. */
export const call_gh_pull_request_base = call("call_gh_pull_request_base");
export const call_gh_pull_request_checkout = (number: number) => call("call_gh_pull_request_checkout", { number });
export const call_git_worktree_list = call("call_git_worktree_list");
export const call_git_worktree_add = (path: string, branch: string) => call("call_git_worktree_add", { path, branch });
export const call_git_worktree_add_detached = (path: string, hash: string) =>
  call("call_git_worktree_add_detached", { path, hash });
/** Refused for a checkout with changes unless `force`, which loses them. */
export const call_git_worktree_remove = (path: string, force: boolean) =>
  call("call_git_worktree_remove", { path, force });
