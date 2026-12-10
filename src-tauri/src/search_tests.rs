use super::*;

#[test]
fn the_text_stays_one_option_value_even_as_a_flag() {
    let text = "--pre=calc.exe 'x' | y";
    assert_eq!(
        build_fd_fzf_pipeline(text, false),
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
            arguments(&["fzf", "--ignore-case", "--filter=--pre=calc.exe 'x' | y"]),
        ]
    );
    assert_eq!(
        build_rg_pipeline(text, false, false, true),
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
        build_ast_grep_pipeline(text),
        [arguments(&[
            "ast-grep",
            "run",
            "--pattern=--pre=calc.exe 'x' | y",
            "--json=stream"
        ])]
    );
}

const RG: Build = |v| build_rg_pipeline(&v.query, v.match_case, v.whole_word, v.regex);

#[test]
fn a_built_pipeline_reads_back_whatever_its_flags_order() {
    let mut pipeline = build_rg_pipeline("a=b", true, true, false);
    pipeline[0].reverse();
    pipeline[0].rotate_right(1);
    assert_eq!(
        read_search_pipeline(RG, &pipeline),
        Some(SearchValues {
            query: "a=b".into(),
            match_case: true,
            whole_word: true,
            regex: false
        })
    );
    let fd_fzf: Build = |v| build_fd_fzf_pipeline(&v.query, v.match_case);
    assert_eq!(
        read_search_pipeline(fd_fzf, &build_fd_fzf_pipeline("x", true)).map(|values| values.match_case),
        Some(true)
    );
}

#[test]
fn a_pipeline_its_builder_doesnt_build_reads_as_none() {
    let mut extra_flag = build_rg_pipeline("a", false, false, true);
    extra_flag[0].push("--pre=calc.exe".into());
    let mut no_case = build_rg_pipeline("a", false, false, true);
    no_case[0].retain(|argument| argument != "--ignore-case");
    let other_tool = build_ast_grep_pipeline("a");
    for pipeline in [extra_flag, no_case, other_tool, vec![vec![]], vec![]] {
        assert_eq!(read_search_pipeline(RG, &pipeline), None);
    }
}

#[test]
fn the_options_become_flags() {
    assert_eq!(
        build_fd_fzf_pipeline("a", true)[1],
        arguments(&["fzf", "--no-ignore-case", "--filter=a"])
    );
    assert_eq!(
        build_rg_pipeline("a", true, true, false),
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
