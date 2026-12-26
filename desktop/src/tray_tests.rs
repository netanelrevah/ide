use super::*;

#[test]
fn the_update_dot_covers_the_top_right_corner_only() {
    let dotted = with_dot(&Image::new_owned(vec![0; 8 * 8 * 4], 8, 8));
    let pixel = |x: usize, y: usize| &dotted.rgba()[(y * 8 + x) * 4..][..4];
    assert_eq!(pixel(6, 2), UPDATE_DOT_RGBA);
    assert_eq!(pixel(1, 6), [0; 4]);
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
