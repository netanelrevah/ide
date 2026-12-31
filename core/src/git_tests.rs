use super::*;

fn arguments(pipeline: Vec<Vec<String>>) -> Vec<String> {
    let [argv] = <[Vec<String>; 1]>::try_from(pipeline).unwrap();
    assert_eq!(argv[..4], ["git", "--no-optional-locks", "-c", "core.quotePath=false"]);
    argv[4..].to_vec()
}

fn parse_hash(printed: &str) -> CommitHash {
    printed.trim_end().to_owned().try_into().unwrap()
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
    let repository = Repository::new(&root);
    assert_eq!(repository.read_worktree_paths(), Vec::<String>::new());
    assert!(repository.read_output(&["init", "--quiet"]).is_some());
    assert_eq!(
        repository.read_worktree_paths(),
        [root.to_string_lossy().replace('\\', "/")]
    );
}

#[test]
fn a_worktree_is_added_in_a_new_folder_and_removed_refused_with_changes_unless_forced() {
    let root = create_test_root("ide-git-worktree-add");
    let checkout = root.join("project-worktrees").join("feature");
    let checkout_path = checkout.to_string_lossy().replace('\\', "/");
    let project = root.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let repository = Repository::new(project);
    let run = |pipeline: Vec<Vec<String>>| repository.read_output(&pipeline[0][1..]).is_some();
    assert!(repository.read_output(&["init", "--quiet"]).is_some());
    let first_commit = [
        "-c",
        "user.name=ide",
        "-c",
        "user.email=ide@localhost",
        "commit",
        "--allow-empty",
        "-mfirst",
    ];
    assert!(repository.read_output(&first_commit).is_some());
    assert!(run(build_worktree_add_pipeline(&checkout_path, "feature")));
    assert!(repository.read_worktree_paths().contains(&checkout_path));
    std::fs::write(checkout.join("new.txt"), "").unwrap();
    assert!(!run(build_worktree_remove_pipeline(&checkout_path, false)));
    assert!(run(build_worktree_remove_pipeline(&checkout_path, true)));
    assert!(!checkout.exists());
    let head = repository.read_output(&["rev-parse", "HEAD"]).unwrap();
    assert!(run(build_worktree_add_detached_pipeline(
        &checkout_path,
        &parse_hash(&head)
    )));
    assert!(run(build_worktree_remove_pipeline(&checkout_path, false)));
}

#[test]
fn a_branch_is_based_where_it_left_main_or_its_gh_merge_base_and_a_detached_head_on_itself() {
    let root = create_test_root("ide-git-branch-base");
    std::fs::create_dir_all(&root).unwrap();
    let repository = Repository::new(root);
    let run = |arguments: &[&str]| repository.read_output(arguments).unwrap().trim_end().to_string();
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
    assert_eq!(repository.read_branch_base(), first);
    run(&["config", "branch.feature.gh-merge-base", "release"]);
    assert_eq!(repository.read_branch_base(), second);
    run(&["switch", "--quiet", "main"]);
    assert_eq!(repository.read_branch_base(), first);
    run(&["switch", "--quiet", "--detach", "feature"]);
    assert_eq!(repository.read_branch_base(), "HEAD");
}

#[test]
fn head_is_the_empty_tree_only_in_a_repository_with_no_commit_whatever_its_hash_format() {
    let root = create_test_root("ide-git-head");
    std::fs::create_dir_all(&root).unwrap();
    assert_eq!(Repository::new(&root).read_head(), "HEAD");
    for format in ["sha1", "sha256"] {
        let project = root.join(format);
        std::fs::create_dir_all(&project).unwrap();
        let repository = Repository::new(&project);
        let run = |arguments: &[&str]| repository.read_output(arguments).unwrap();
        run(&["init", "--quiet", &format!("--object-format={format}")]);
        let empty_tree = run(&["write-tree"]).trim_end().to_string();
        assert_eq!(repository.read_head(), empty_tree);
        std::fs::write(project.join("new.txt"), "one\ntwo\n").unwrap();
        run(&["add", "new.txt"]);
        let diff = run(&build_diff_pipeline(&[&repository.read_head()], "new.txt")[0][1..]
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
        assert_eq!(repository.read_head(), "HEAD");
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
        arguments(build_commit_pipeline(Some("--amend"), false)),
        ["commit", "--message", "--amend"]
    );
    assert_eq!(arguments(build_restore_pipeline(path)), ["restore", "--", path]);
    assert_eq!(
        arguments(build_stash_push_pipeline(Some("--all"), true)),
        ["stash", "push", "--include-untracked", "--message", "--all"]
    );
}

#[test]
fn check_ignore_takes_paths_past_the_command_line_limit_on_its_input() {
    let root = create_test_root("ide-git-check-ignore-input");
    std::fs::create_dir_all(&root).unwrap();
    assert!(Repository::new(&root).read_output(&["init", "--quiet"]).is_some());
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
        arguments(build_stash_pipeline("drop", 2)),
        ["stash", "drop", "stash@{2}"]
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
    let push = ["-c", "push.autoSetupRemote=true", "push"];
    assert_eq!(arguments(build_push_pipeline(false)), push);
    assert_eq!(
        arguments(build_push_pipeline(true)),
        [&push[..], &["--force-with-lease"]].concat()
    );
    assert!(arguments(build_branch_list_pipeline(false))[2].starts_with("--format="));
    assert_eq!(arguments(build_branch_list_pipeline(true))[2], "--remotes");
}

/// A new repository `name` on main with one commit, and its runner of git commands.
fn create_repository(name: &str) -> (std::path::PathBuf, impl Fn(&[&str]) -> Option<String>) {
    let root = create_test_root(name);
    std::fs::create_dir_all(&root).unwrap();
    let repository = Repository::new(&root);
    let run = move |arguments: &[&str]| {
        let identity = ["-c", "user.name=ide", "-c", "user.email=ide@localhost"];
        repository.read_output(&[&identity, arguments].concat())
    };
    run(&["init", "--quiet", "--initial-branch=main"]).unwrap();
    std::fs::write(root.join("first.txt"), "one\n").unwrap();
    run(&["add", "--all"]).unwrap();
    run(&["commit", "--quiet", "-mfirst"]).unwrap();
    (root, run)
}

#[test]
fn a_branch_is_created_from_another_and_deleted_refused_when_not_merged_unless_forced() {
    let (root, run) = create_repository("ide-git-branch-delete");
    let repository = Repository::new(root);
    let start = |pipeline: Vec<Vec<String>>| repository.read_output(&pipeline[0][1..]).is_some();
    assert!(start(build_branch_create_pipeline("fix", None)));
    run(&["commit", "--quiet", "--allow-empty", "-msecond"]).unwrap();
    assert!(start(build_branch_create_pipeline("from-main", Some("main"))));
    assert_eq!(run(&["rev-parse", "HEAD"]), run(&["rev-parse", "main"]));
    assert!(!start(build_branch_create_pipeline("--detach", None)));
    assert!(!start(build_branch_delete_pipeline("fix", false)));
    assert!(start(build_branch_delete_pipeline("fix", true)));
    assert_eq!(
        arguments(build_remote_branch_delete_pipeline("origin/feat/fix")),
        ["push", "--delete", "--end-of-options", "origin", "refs/heads/feat/fix"]
    );
}

#[test]
fn an_operation_stopped_on_conflicts_is_read_and_aborted_back_to_where_it_started() {
    let (root, run) = create_repository("ide-git-operation");
    let repository = Repository::new(&root);
    run(&["switch", "--quiet", "--create", "fix"]).unwrap();
    std::fs::write(root.join("first.txt"), "fix\n").unwrap();
    run(&["commit", "--quiet", "--all", "-mfix"]).unwrap();
    run(&["switch", "--quiet", "main"]).unwrap();
    std::fs::write(root.join("first.txt"), "main\n").unwrap();
    run(&["commit", "--quiet", "--all", "-mmain"]).unwrap();
    assert_eq!(repository.read_operation(), None);
    for (command, operation) in [
        ("merge", Operation::Merge),
        ("rebase", Operation::Rebase),
        ("cherry-pick", Operation::CherryPick),
    ] {
        assert_eq!(run(&[command, "fix"]), None);
        assert_eq!(repository.read_operation(), Some(operation));
        run(&build_abort_pipeline(operation)[0][1..]
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>())
        .unwrap();
        assert_eq!(repository.read_operation(), None);
        assert_eq!(
            std::fs::read_to_string(root.join("first.txt")).unwrap().trim_end(),
            "main"
        );
    }
}

#[test]
fn an_amend_keeps_the_message_when_given_none_and_a_restore_keeps_what_is_staged() {
    let (root, run) = create_repository("ide-git-amend");
    let run = |pipeline: Vec<Vec<String>>| run(&pipeline[0][1..].iter().map(String::as_str).collect::<Vec<_>>());
    let file = root.join("first.txt");
    std::fs::write(&file, "staged\n").unwrap();
    run(build_add_pipeline(None)).unwrap();
    std::fs::write(&file, "unstaged\n").unwrap();
    run(build_restore_pipeline("first.txt")).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap().trim_end(), "staged");
    run(build_commit_pipeline(None, true)).unwrap();
    let log = || Repository::new(&root).read_output(&["log", "--format=%s"]);
    assert_eq!(log().as_deref(), Some("first\n"));
    run(build_commit_pipeline(Some("second"), true)).unwrap();
    assert_eq!(log().as_deref(), Some("second\n"));
}

#[test]
fn a_stashs_parents_are_its_commit_its_index_and_its_untracked_files() {
    let (root, run) = create_repository("ide-git-stash-parents");
    std::fs::write(root.join("new.txt"), "new\n").unwrap();
    run(&["stash", "push", "--include-untracked"]).unwrap();
    let stash = run(&["rev-parse", "stash@{0}"]).unwrap();
    let pipeline = build_parents_pipeline(&parse_hash(&stash));
    let parents = Repository::new(root).read_output(&pipeline[0][1..]).unwrap();
    let parents: Vec<&str> = parents.lines().collect();
    assert_eq!(parents.len(), 3);
    assert_eq!(
        Some(parents[0]),
        run(&["rev-parse", "HEAD"]).as_deref().map(str::trim_end)
    );
    let files = run(&["ls-tree", "--name-only", parents[2]]).unwrap();
    assert_eq!(files, "new.txt\n");
}

#[test]
fn a_comparison_starts_where_the_branch_left_the_other_and_lists_each_file_with_its_status_and_counts() {
    let (root, run) = create_repository("ide-git-compare");
    let left = run(&["rev-parse", "HEAD"]).unwrap().trim_end().to_string();
    run(&["switch", "--quiet", "--create", "fix"]).unwrap();
    std::fs::write(root.join("new.txt"), "one\ntwo\n").unwrap();
    run(&["add", "--all"]).unwrap();
    run(&["commit", "--quiet", "-msecond"]).unwrap();
    std::fs::write(root.join("first.txt"), "changed\n").unwrap();
    run(&["branch", "ahead", "main"]).unwrap();
    let repository = Repository::new(root);
    assert_eq!(repository.read_compare_base(Some("ahead"), "HEAD"), Ok(left.clone()));
    assert_eq!(repository.read_compare_base(None, "HEAD"), Ok(left.clone()));
    assert!(repository.read_compare_base(Some("--all"), "HEAD").is_err());
    let read = |pipeline: Vec<Vec<String>>| repository.read_output(&pipeline[0][1..]).unwrap();
    assert_eq!(read(build_hash_pipeline(&left)).trim_end(), left);
    let head = run(&["rev-parse", "HEAD"]).unwrap();
    let left = parse_hash(&left);
    let committed = read(build_compare_pipeline(&left, Some(&parse_hash(&head))));
    assert!(committed.ends_with(" A\tnew.txt\n2\t0\tnew.txt\n"), "{committed}");
    let output = read(build_compare_pipeline(&left, None));
    let lines: Vec<&str> = output.lines().collect();
    assert!(
        lines[0].ends_with(" M\tfirst.txt") && lines[1].ends_with(" A\tnew.txt"),
        "{output}"
    );
    assert_eq!(lines[2..], ["1\t1\tfirst.txt", "2\t0\tnew.txt"]);
    assert!(CommitHash::try_from("--output=evil".to_owned()).is_err());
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
