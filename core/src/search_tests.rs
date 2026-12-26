use super::*;

#[test]
fn the_file_list_is_made_once_per_folder_until_forgotten() {
    let lists = FileLists::default();
    let made = std::cell::Cell::new(0);
    let list = |files: &'static [u8]| {
        made.set(made.get() + 1);
        Ok(files.to_vec())
    };
    assert_eq!(*lists.get_or_list("a", None, || list(b"x")).unwrap(), b"x");
    assert_eq!(*lists.get_or_list("a", None, || list(b"y")).unwrap(), b"x");
    assert_eq!(*lists.get_or_list("a", Some("src"), || list(b"s")).unwrap(), b"s");
    assert_eq!(*lists.get_or_list("b", None, || list(b"b")).unwrap(), b"b");
    assert_eq!(made.get(), 3);
    lists.forget("a");
    assert_eq!(*lists.get_or_list("a", None, || list(b"z")).unwrap(), b"z");
    assert_eq!(*lists.get_or_list("b", None, || list(b"?")).unwrap(), b"b");
    assert!(
        lists
            .get_or_list("c", None, || Err(std::io::Error::other("no fd")))
            .is_err()
    );
}

#[test]
fn a_change_during_a_walk_keeps_no_list_and_other_folders_walk_meanwhile() {
    let lists = FileLists::default();
    let walked = lists
        .get_or_list("a", None, || {
            // Another folder's walk and the watcher's change, both while this walk runs.
            assert_eq!(
                *lists.get_or_list("a", Some("src"), || Ok(b"s".to_vec())).unwrap(),
                b"s"
            );
            lists.forget("a");
            Ok(b"old".to_vec())
        })
        .unwrap();
    assert_eq!(*walked, b"old");
    assert_eq!(*lists.get_or_list("a", None, || Ok(b"new".to_vec())).unwrap(), b"new");
}

#[test]
fn the_text_stays_one_option_value_even_as_a_flag() {
    let text = "--pre=calc.exe 'x' | y";
    assert_eq!(
        build_fd_fzf_pipeline("fd", text, false, None),
        [
            arguments(&[
                "fd",
                "--type",
                "file",
                "--hidden",
                "--exclude=.git",
                "--path-separator",
                "/"
            ]),
            arguments(&["fzf", "-i", "--filter=--pre=calc.exe 'x' | y"]),
        ]
    );
    assert_eq!(
        build_rg_pipeline(text, false, false, true, None),
        [arguments(&[
            "rg",
            "--json",
            "--hidden",
            "--glob=!.git",
            "--path-separator",
            "/",
            "--ignore-case",
            "--regexp=--pre=calc.exe 'x' | y"
        ])]
    );
    assert_eq!(
        build_ast_grep_pipeline(text, None),
        [arguments(&[
            "ast-grep",
            "run",
            "--pattern=--pre=calc.exe 'x' | y",
            "--json=stream"
        ])]
    );
}

const RG: Build = |v| build_rg_pipeline(&v.query, v.match_case, v.whole_word, v.regex, v.path.as_deref());

#[test]
fn a_built_pipeline_reads_back_whatever_its_flags_order() {
    let mut pipeline = build_rg_pipeline("a=b", true, true, false, Some("src"));
    pipeline[0].reverse();
    pipeline[0].rotate_right(1);
    assert_eq!(
        read_search_pipeline(RG, &pipeline, Some("src")),
        Some(SearchValues {
            path: Some("src".into()),
            query: "a=b".into(),
            match_case: true,
            whole_word: true,
            regex: false
        })
    );
    let fd_fzf: Build = |v| build_fd_fzf_pipeline("fd", &v.query, v.match_case, v.path.as_deref());
    let pipeline = build_fd_fzf_pipeline("fd", "x", true, None);
    assert_eq!(
        read_search_pipeline(fd_fzf, &pipeline, None).map(|values| values.match_case),
        Some(true)
    );
}

#[test]
fn fd_goes_by_debians_name_only_on_linux_without_fd() {
    let debians = if cfg!(target_os = "linux") { "fdfind" } else { "fd" };
    assert_eq!(fd_program(|program| program == "fdfind"), debians);
    assert_eq!(fd_program(|_| true), "fd");
    assert_eq!(fd_program(|_| false), "fd");
}

#[test]
fn a_pipeline_its_builder_doesnt_build_reads_as_none() {
    let mut extra_flag = build_rg_pipeline("a", false, false, true, None);
    extra_flag[0].push("--pre=calc.exe".into());
    let mut no_case = build_rg_pipeline("a", false, false, true, None);
    no_case[0].retain(|argument| argument != "--ignore-case");
    let other_tool = build_ast_grep_pipeline("a", None);
    for pipeline in [extra_flag, no_case, other_tool, vec![vec![]], vec![]] {
        assert_eq!(read_search_pipeline(RG, &pipeline, None), None);
    }
}

#[test]
fn a_folder_ends_each_tool_s_arguments() {
    assert_eq!(
        build_fd_fzf_pipeline("fd", "a", true, Some("src"))[0].last().unwrap(),
        "--search-path=src"
    );
    assert_eq!(
        build_rg_pipeline("a", true, true, false, Some("src"))[0][9..],
        ["--regexp=a", "--", "src"]
    );
    assert_eq!(
        build_ast_grep_pipeline("a", Some("src"))[0][3..],
        ["--json=stream", "--", "src"]
    );
}

#[test]
fn the_options_become_flags() {
    assert_eq!(
        build_fd_fzf_pipeline("fd", "a", true, None)[1],
        arguments(&["fzf", "+i", "--filter=a"])
    );
    assert_eq!(
        build_rg_pipeline("a", true, true, false, None),
        [arguments(&[
            "rg",
            "--json",
            "--hidden",
            "--glob=!.git",
            "--path-separator",
            "/",
            "--case-sensitive",
            "--word-regexp",
            "--fixed-strings",
            "--regexp=a"
        ])]
    );
}
