use super::*;

#[test]
fn an_open_project_shows_in_its_window_a_new_one_joins_into_or_needs_a_window() {
    let mut windows = ProjectsByWindow::default();
    windows.insert("project-0".into(), vec!["C:\\alpha".into()]);
    assert_eq!(
        windows.existing_window_to_show("C:\\alpha", Some("project-1")),
        Some("project-0".into())
    );
    assert_eq!(windows.existing_window_to_show("C:\\beta", None), None);
    assert_eq!(windows.existing_window_to_show("C:\\beta", Some("main")), None);
    assert_eq!(windows.existing_window_to_show("C:\\beta", Some("panel-3")), None);
    assert_eq!(
        windows.existing_window_to_show("C:\\beta", Some("project-0")),
        Some("project-0".into())
    );
    assert_eq!(windows["project-0"], ["C:\\alpha", "C:\\beta"]);
}

#[test]
fn a_closed_tab_opens_again_as_a_new_tab() {
    let mut windows = ProjectsByWindow::default();
    windows.insert("project-0".into(), vec!["C:\\alpha".into(), "C:\\beta".into()]);
    windows.close("project-0", "C:\\alpha");
    assert_eq!(windows["project-0"], ["C:\\beta"]);
    assert_eq!(windows.existing_window_to_show("C:\\alpha", None), None);
}

#[test]
fn a_window_works_only_in_its_own_open_projects_and_their_opened_checkouts() {
    let mut windows = ProjectsByWindow::default();
    windows.insert("project-0".into(), vec!["C:\\alpha".into(), "C:\\beta".into()]);
    windows.insert("project-1".into(), vec!["C:\\gamma".into()]);
    let checkouts = Checkouts::from([("C:\\beta".into(), HashSet::from(["C:/beta-fix".into()]))]);
    let check = |windows: &ProjectsByWindow, label, root| windows.check_project(label, root, &checkouts);
    assert_eq!(check(&windows, "project-0", "C:\\beta"), Ok(()));
    assert_eq!(check(&windows, "project-0", "C:/beta-fix"), Ok(()));
    let refused = |root: &str| Err(format!("{root}: not a project of this window"));
    assert_eq!(check(&windows, "project-0", "C:\\gamma"), refused("C:\\gamma"));
    assert_eq!(check(&windows, "project-1", "C:/beta-fix"), refused("C:/beta-fix"));
    assert_eq!(check(&windows, "main", "C:\\alpha"), refused("C:\\alpha"));
    windows.close("project-0", "C:\\beta");
    assert_eq!(check(&windows, "project-0", "C:\\beta"), refused("C:\\beta"));
    assert_eq!(check(&windows, "project-0", "C:/beta-fix"), refused("C:/beta-fix"));
}

#[test]
fn a_windows_recents_line_follows_its_projects_and_stays_after_it_closes() {
    let windows = |paths: &[&str]| {
        ProjectsByWindow(HashMap::from([(
            "project-0".into(),
            paths.iter().map(|p| p.to_string()).collect(),
        )]))
    };
    let (alpha, alpha_beta, alpha_beta_gamma) = (windows(&["a"]), windows(&["a", "b"]), windows(&["a", "b", "c"]));
    assert_eq!(recent_lines_changed(&alpha, &alpha_beta), [("a\tb".into(), true)]);
    assert_eq!(
        recent_lines_changed(&alpha_beta, &alpha_beta_gamma),
        [("a\tb".into(), false), ("a\tb\tc".into(), true)]
    );
    assert_eq!(recent_lines_changed(&alpha_beta, &alpha), [("a\tb".into(), false)]);
    assert_eq!(recent_lines_changed(&alpha_beta, &alpha_beta), []);
    assert_eq!(recent_lines_changed(&alpha_beta, &ProjectsByWindow::default()), []);
}
