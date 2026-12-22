use super::*;

#[test]
fn the_update_dot_covers_the_top_right_corner_only() {
    let dotted = with_dot(&Image::new_owned(vec![0; 8 * 8 * 4], 8, 8));
    let pixel = |x: usize, y: usize| &dotted.rgba()[(y * 8 + x) * 4..][..4];
    assert_eq!(pixel(6, 2), UPDATE_DOT_RGBA);
    assert_eq!(pixel(1, 6), [0; 4]);
}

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
fn a_windows_place_goes_to_its_projects_as_it_moves_maximized_over_its_last_size_and_stays_after_it_closes() {
    let mut placements = Placements::default();
    let mut windows = ProjectsByWindow::default();
    windows.insert("project-0".into(), vec!["C:\\alpha".into()]);
    placements.projects_changed(&windows);
    let normal = Placement {
        x: 10,
        y: 20,
        width: 800,
        height: 600,
        maximized: false,
    };
    placements.record("project-0", normal);
    placements.record(
        "project-0",
        Placement {
            x: -8,
            y: -8,
            width: 1936,
            height: 1048,
            maximized: true,
        },
    );
    let maximized = Placement {
        maximized: true,
        ..normal
    };
    assert_eq!(placements.by_project, HashMap::from([("C:\\alpha".into(), maximized)]));
    windows.get_mut("project-0").unwrap().push("C:\\beta".into());
    placements.projects_changed(&windows);
    windows.remove("project-0");
    placements.projects_changed(&windows);
    assert!(placements.by_window.is_empty());
    assert_eq!(
        placements.by_project,
        HashMap::from([("C:\\alpha".into(), maximized), ("C:\\beta".into(), maximized)])
    );
    assert_eq!(
        toml::from_str::<Placements>(&toml::to_string(&placements).unwrap())
            .unwrap()
            .by_project,
        placements.by_project
    );
}

#[test]
fn only_the_last_of_many_moves_saves() {
    let mut placements = Placements::default();
    let counts: Vec<u64> = (0..50).map(|_| placements.count_move()).collect();
    let saving: Vec<u64> = counts
        .into_iter()
        .filter(|&count| placements.is_last_move(count))
        .collect();
    assert_eq!(saving, [50]);
}

#[test]
fn the_open_windows_go_front_first_as_they_open_and_gain_focus_and_drop_out_as_they_close() {
    let mut placements = Placements::default();
    let mut windows = ProjectsByWindow::default();
    let open = |projects: &[&str], minimized: bool| OpenWindow {
        projects: projects.iter().map(|p| p.to_string()).collect(),
        minimized,
    };
    for (label, project) in [("project-0", "a"), ("project-1", "b"), ("project-2", "c")] {
        windows.insert(label.into(), vec![project.into()]);
        placements.projects_changed(&windows);
    }
    placements.focus_changed("project-0", true);
    placements.minimized_labels.insert("project-1".into());
    assert_eq!(
        placements.open_windows(),
        OpenWindows {
            focused: true,
            front_first: vec![open(&["a"], false), open(&["c"], false), open(&["b"], true)]
        }
    );
    placements.focus_changed("project-0", false);
    windows.remove("project-2");
    windows.get_mut("project-0").unwrap().push("d".into());
    placements.projects_changed(&windows);
    let saved = OpenWindows {
        focused: false,
        front_first: vec![open(&["a", "d"], false), open(&["b"], true)],
    };
    assert_eq!(placements.open_windows(), saved);
    assert_eq!(
        toml::from_str::<OpenWindows>(&toml::to_string(&saved).unwrap()).unwrap(),
        saved
    );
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
