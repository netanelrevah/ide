use super::*;

fn arguments(pipeline: Vec<Vec<String>>) -> Vec<String> {
    let [argv] = <[Vec<String>; 1]>::try_from(pipeline).unwrap();
    assert_eq!(argv[..4], ["git", "--no-optional-locks", "-c", "core.quotePath=false"]);
    argv[4..].to_vec()
}

/// The temp folder as git writes it: long (a runner's can be 8.3-short, `RUNNER~1`), links resolved, no `\\?\`.
fn create_test_root(name: &str) -> std::path::PathBuf {
    let temp = std::fs::canonicalize(std::env::temp_dir()).unwrap();
    let root = std::path::PathBuf::from(temp.to_string_lossy().trim_start_matches(r"\\?\")).join(name);
    let _ = std::fs::remove_dir_all(&root);
    root
}

#[test]
fn a_status_sends_the_rows_the_page_shows_then_what_it_counted() {
    let (sender, receiver) = std::sync::mpsc::channel();
    let send = cap_status(move |event| sender.send(event).unwrap());
    let stdout = |line: String| Event::Stdout { line };
    send(stdout("## main".into()));
    send(stdout("M  staged.rs".into()));
    for number in 0..STATUS_ROWS_KEPT + 20 {
        send(stdout(format!("?? new/{number}.txt")));
    }
    send(Event::Exit { code: Some(0) });
    drop(send);
    let events: Vec<Event> = receiver.iter().collect();
    assert_eq!(events.len(), 1 + 1 + STATUS_ROWS_KEPT + 2);
    assert_eq!(events[0], stdout("## main".into()));
    assert_eq!(events[1], stdout("M  staged.rs".into()));
    assert_eq!(
        events[STATUS_ROWS_KEPT + 1],
        stdout(format!("?? new/{}.txt", STATUS_ROWS_KEPT - 1))
    );
    assert_eq!(
        events[STATUS_ROWS_KEPT + 2],
        stdout("## 1 staged, 520 changes, 521 files".into())
    );
    assert_eq!(events[STATUS_ROWS_KEPT + 3], Event::Exit { code: Some(0) });
}

#[test]
fn worktree_paths_as_git_writes_them_none_outside_a_repository() {
    let root = create_test_root("ide-git-worktree-paths");
    std::fs::create_dir_all(&root).unwrap();
    assert_eq!(read_worktree_paths(&root), Vec::<String>::new());
    assert!(read_output(&root, &["init", "--quiet"]).is_some());
    assert_eq!(read_worktree_paths(&root), [root.to_string_lossy().replace('\\', "/")]);
}

#[test]
fn a_worktree_is_added_in_a_new_folder_and_removed_refused_with_changes_unless_forced() {
    let root = create_test_root("ide-git-worktree-add");
    let checkout = root.join("project-worktrees").join("feature");
    let checkout_path = checkout.to_string_lossy().replace('\\', "/");
    let project = root.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let run = |pipeline: Vec<Vec<String>>| read_output(&project, &pipeline[0][1..]).is_some();
    assert!(read_output(&project, &["init", "--quiet"]).is_some());
    let first_commit = [
        "-c",
        "user.name=ide",
        "-c",
        "user.email=ide@localhost",
        "commit",
        "--allow-empty",
        "-mfirst",
    ];
    assert!(read_output(&project, &first_commit).is_some());
    assert!(run(build_worktree_add_pipeline(&checkout_path, "feature")));
    assert!(read_worktree_paths(&project).contains(&checkout_path));
    std::fs::write(checkout.join("new.txt"), "").unwrap();
    assert!(!run(build_worktree_remove_pipeline(&checkout_path, false)));
    assert!(run(build_worktree_remove_pipeline(&checkout_path, true)));
    assert!(!checkout.exists());
}

#[test]
fn a_branch_is_based_where_it_left_main_or_its_gh_merge_base_and_a_detached_head_on_itself() {
    let root = create_test_root("ide-git-branch-base");
    std::fs::create_dir_all(&root).unwrap();
    let run = |arguments: &[&str]| read_output(&root, arguments).unwrap().trim_end().to_string();
    let commit = |message: &str| {
        run(&[
            "-c",
            "user.name=ide",
            "-c",
            "user.email=ide@localhost",
            "commit",
            "--allow-empty",
            "--quiet",
            message,
        ]);
        run(&["rev-parse", "HEAD"])
    };
    run(&["init", "--quiet", "--initial-branch=main"]);
    let first = commit("-mfirst");
    run(&["switch", "--quiet", "--create", "release"]);
    let second = commit("-msecond");
    run(&["switch", "--quiet", "--create", "feature"]);
    commit("-mthird");
    assert_eq!(read_branch_base(&root), first);
    run(&["config", "branch.feature.gh-merge-base", "release"]);
    assert_eq!(read_branch_base(&root), second);
    run(&["switch", "--quiet", "main"]);
    assert_eq!(read_branch_base(&root), first);
    run(&["switch", "--quiet", "--detach", "feature"]);
    assert_eq!(read_branch_base(&root), "HEAD");
}

#[test]
fn a_path_never_reads_as_an_option() {
    let path = "--output=C:/evil";
    assert_eq!(
        arguments(build_diff_pipeline(&["HEAD"], path)),
        ["diff", "--no-ext-diff", "--unified=0", "HEAD", "--", path]
    );
    assert_eq!(
        arguments(build_diff_pipeline(&["abc", "HEAD"], path)),
        ["diff", "--no-ext-diff", "--unified=0", "abc", "HEAD", "--", path]
    );
    assert_eq!(
        arguments(build_ls_files_pipeline(path)),
        ["ls-files", "--error-unmatch", "--", path]
    );
    assert_eq!(
        arguments(build_show_base_pipeline("HEAD", path)),
        ["show", "HEAD:./--output=C:/evil"]
    );
    assert_eq!(arguments(build_last_commits_pipeline(path))[5..], ["--", path]);
    assert_eq!(
        arguments(build_check_ignore_pipeline(&[path.into(), "src/".into()])),
        ["check-ignore", "--", path, "src/"]
    );
    assert_eq!(arguments(build_add_pipeline(Some(path))), ["add", "--", path]);
    assert_eq!(
        arguments(build_reset_pipeline(Some(path))),
        ["reset", "--quiet", "--", path]
    );
    assert_eq!(
        arguments(build_commit_pipeline("--amend")),
        ["commit", "--message", "--amend"]
    );
    assert_eq!(
        arguments(build_stash_push_pipeline(Some("--all"), true)),
        ["stash", "push", "--include-untracked", "--message", "--all"]
    );
}

#[test]
fn a_stash_is_named_by_its_index_and_push_takes_no_message_when_none() {
    assert_eq!(arguments(build_stash_push_pipeline(None, false)), ["stash", "push"]);
    assert_eq!(
        arguments(build_stash_pipeline(&["show", "--patch"], 2)),
        ["stash", "show", "--patch", "stash@{2}"]
    );
    assert_eq!(
        arguments(build_stash_pipeline(&["drop"], 0)),
        ["stash", "drop", "stash@{0}"]
    );
}

#[test]
fn a_switch_never_reads_the_branch_as_an_option_and_a_push_forces_only_with_a_lease() {
    assert_eq!(
        arguments(build_switch_pipeline("--detach", false)),
        ["switch", "--end-of-options", "--detach"]
    );
    assert_eq!(
        arguments(build_switch_pipeline("origin/fix", true)),
        ["switch", "--track", "--end-of-options", "origin/fix"]
    );
    assert_eq!(arguments(build_push_pipeline(false)), ["push"]);
    assert_eq!(arguments(build_push_pipeline(true)), ["push", "--force-with-lease"]);
    assert_eq!(arguments(build_branch_list_pipeline())[..2], ["branch", "--all"]);
}

#[test]
fn no_path_stages_or_unstages_everything_and_numstat_reads_the_index_when_staged() {
    assert_eq!(arguments(build_add_pipeline(None)), ["add", "--all"]);
    assert_eq!(arguments(build_reset_pipeline(None)), ["reset", "--quiet"]);
    assert_eq!(
        arguments(build_diff_numstat_pipeline(true)),
        ["diff", "--cached", "--numstat", "--no-renames"]
    );
    assert_eq!(
        arguments(build_diff_numstat_pipeline(false)),
        ["diff", "--numstat", "--no-renames"]
    );
}
