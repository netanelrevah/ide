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
fn head_is_the_empty_tree_only_in_a_repository_with_no_commit_whatever_its_hash_format() {
    let root = create_test_root("ide-git-head");
    std::fs::create_dir_all(&root).unwrap();
    assert_eq!(read_head(&root), "HEAD");
    for format in ["sha1", "sha256"] {
        let project = root.join(format);
        std::fs::create_dir_all(&project).unwrap();
        let run = |arguments: &[&str]| read_output(&project, arguments).unwrap();
        run(&["init", "--quiet", &format!("--object-format={format}")]);
        let empty_tree = run(&["write-tree"]).trim_end().to_string();
        assert_eq!(read_head(&project), empty_tree);
        std::fs::write(project.join("new.txt"), "one\ntwo\n").unwrap();
        run(&["add", "new.txt"]);
        let diff = run(&build_diff_pipeline(&[&read_head(&project)], "new.txt")[0][1..]
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>());
        assert!(diff.contains("@@ -0,0 +1,2 @@"), "{diff}");
        run(&[
            "-c",
            "user.name=ide",
            "-c",
            "user.email=ide@localhost",
            "commit",
            "--quiet",
            "--message=first",
        ]);
        assert_eq!(read_head(&project), "HEAD");
    }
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
fn check_ignore_takes_paths_past_the_command_line_limit_on_its_input() {
    let root = create_test_root("ide-git-check-ignore-input");
    std::fs::create_dir_all(&root).unwrap();
    assert!(read_output(&root, &["init", "--quiet"]).is_some());
    std::fs::write(root.join(".gitignore"), "*.log\nbuild*/\n").unwrap();
    let paths: Vec<String> = (0..5000)
        .map(|index| match index % 3 {
            0 => format!("a-long-folder-name/entry-with-a-long-name-{index}.log"),
            1 => format!("a-long-folder-name/entry-with-a-long-name-{index}.txt"),
            _ => format!("a-long-folder-name/build{index}/"),
        })
        .collect();
    let input = paths.join("\n").into_bytes();
    assert!(input.len() > 200_000);
    let (sender, receiver) = std::sync::mpsc::channel();
    let pipeline = build_check_ignore_pipeline();
    let send = move |batch| sender.send(batch).unwrap();
    crate::runner::start(
        &crate::runner::Runs::default(),
        &pipeline,
        root.to_str().unwrap(),
        Default::default(),
        Some(input),
        send,
    )
    .unwrap();
    let ignored: Vec<String> = receiver
        .iter()
        .flatten()
        .filter_map(|event| match event {
            crate::runner::Event::Stdout { line } => Some(line),
            _ => None,
        })
        .collect();
    let expected: Vec<&String> = paths.iter().filter(|path| !path.ends_with(".txt")).collect();
    assert_eq!(ignored.iter().collect::<Vec<_>>(), expected);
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
    assert!(arguments(build_branch_list_pipeline(false))[1].starts_with("--format="));
    assert_eq!(
        arguments(build_branch_list_pipeline(true))[..2],
        ["branch", "--remotes"]
    );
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
