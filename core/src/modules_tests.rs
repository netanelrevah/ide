use super::*;

struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str, files: &[(&str, &str)]) -> Self {
        let folder = std::env::temp_dir().join(format!("ide-modules-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let fixture = Self(folder);
        for (path, text) in files {
            let path = fixture.checkout().root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        fixture
    }

    fn checkout(&self) -> Checkout {
        Checkout::new(self.0.join("checkout"))
    }

    fn modules(&self) -> Modules {
        Modules::new(self.0.join("data"))
    }

    fn quoted(&self, path: &str) -> String {
        quote_path(&self.checkout().root.join(path))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn go_fixture(name: &str) -> Fixture {
    Fixture::new(
        name,
        &[
            (
                "go.work",
                "go 1.24 // the toolchain's\n\nuse .\nuse (\n\t./api\n\t\"./libs/log\" // ours\n\t./libs/time\n\t./old\n\t../outside\n)\n\
                 replace example.com/fork v1.0.0 => ./fork\nreplace example.com/both => example.com/pinned v1.2.3\n",
            ),
            ("go.mod", "module example.com/root\n"),
            ("api/go.mod", "module example.com/api\nrequire example.com/log v0.0.0\n"),
            (
                "libs/log/go.mod",
                "module example.com/log\nrequire (\n\texample.com/time v0.0.0 // indirect\n)\n",
            ),
            (
                "libs/time/go.mod",
                "module example.com/time\nreplace (\n\texample.com/clock => ../clock\n\texample.com/both => ../both\n\
                 \texample.com/api => ../../api\n)\n",
            ),
            ("old/go.mod", "module example.com/old\n"),
        ],
    )
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[test]
fn every_module_is_active_until_some_are_chosen() {
    let fixture = go_fixture("all");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    let all = Workspace {
        kind: Kind::Go,
        active: strings(&["api", "libs/log", "libs/time", "old"]),
        inactive: vec![],
        required: vec![],
    };
    assert_eq!(modules.workspaces(&checkout).unwrap(), [all]);
    assert!(modules.inactive(&checkout).unwrap().is_none());
    assert!(modules.go_work(&checkout).unwrap().is_none());
}

#[test]
fn a_selection_lists_what_its_modules_require() {
    let fixture = go_fixture("required");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    modules
        .set_active(&checkout, Kind::Go, Some(strings(&["api", "gone"])))
        .unwrap();
    let workspace = modules.workspaces(&checkout).unwrap().remove(0);
    assert_eq!(workspace.active, ["api"]);
    assert_eq!(workspace.inactive, ["libs/log", "libs/time", "old"]);
    assert_eq!(workspace.required, ["libs/log", "libs/time"]);

    let inactive = modules.inactive(&checkout).unwrap().unwrap();
    assert_eq!(inactive.patterns, ["/libs/log/", "/libs/time/", "/old/"]);
    assert_eq!(
        std::fs::read_to_string(inactive.file).unwrap(),
        "/libs/log/\n/libs/time/\n/old/\n"
    );

    modules
        .set_active(
            &checkout,
            Kind::Go,
            Some(strings(&["api", "libs/log", "libs/time", "old"])),
        )
        .unwrap();
    assert!(modules.go_work(&checkout).unwrap().is_none());
}

#[test]
fn the_generated_go_work_replaces_the_inactive_modules() {
    let fixture = go_fixture("go-work");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    modules
        .set_active(&checkout, Kind::Go, Some(strings(&["api"])))
        .unwrap();
    let file = modules.go_work(&checkout).unwrap().unwrap();
    let expected = [
        "go 1.24".to_string(),
        format!("use {}", fixture.quoted("")),
        format!("use {}", fixture.quoted("api")),
        format!("use {}", fixture.quoted("../outside")),
        format!("replace example.com/fork v1.0.0 => {}", fixture.quoted("fork")),
        "replace example.com/both => example.com/pinned v1.2.3".into(),
        format!("replace example.com/log => {}", fixture.quoted("libs/log")),
        format!("replace example.com/time => {}", fixture.quoted("libs/time")),
        format!("replace example.com/clock => {}", fixture.quoted("libs/clock")),
        format!("replace example.com/old => {}", fixture.quoted("old")),
    ];
    assert_eq!(
        std::fs::read_to_string(file).unwrap().lines().collect::<Vec<_>>(),
        expected
    );
}

#[test]
fn quoted_paths_are_as_go_writes_a_folder() {
    let (path, quoted) = if cfg!(windows) {
        (r"C:\work\repo\../outside/api", r#""C:\\work\\outside\\api""#)
    } else {
        ("/work/repo/../outside/api", r#""/work/outside/api""#)
    };
    assert_eq!(quote_path(Path::new(path)), quoted);
}

#[test]
fn uv_members_follow_the_globs_and_ty_excludes_the_inactive() {
    let member = "[project]\nname = \"member\"\n";
    let fixture = Fixture::new(
        "uv",
        &[
            (
                "pyproject.toml",
                "[tool.uv.workspace]\nmembers = [\"packages/*\", \"app\"]\nexclude = [\"packages/skipped\"]\n",
            ),
            ("app/pyproject.toml", member),
            ("packages/one/pyproject.toml", member),
            ("packages/two/pyproject.toml", member),
            ("packages/skipped/pyproject.toml", member),
            ("packages/no-manifest/readme.md", ""),
        ],
    );
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    assert_eq!(
        modules.workspaces(&checkout).unwrap()[0].active,
        ["app", "packages/one", "packages/two"]
    );
    assert_eq!(modules.ty_options(&checkout, None).unwrap(), None);

    modules
        .set_active(&checkout, Kind::Python, Some(strings(&["app"])))
        .unwrap();
    let options = json!({"logLevel": "info", "configuration": {"src": {"exclude": ["mine"]}}});
    assert_eq!(
        modules.ty_options(&checkout, Some(options)).unwrap().unwrap(),
        json!({"logLevel": "info", "configuration": {"src": {"exclude": ["mine", "packages/one", "packages/two"]}}})
    );
    assert_eq!(
        modules.ty_options(&checkout, None).unwrap().unwrap(),
        json!({"configuration": {"src": {"exclude": ["packages/one", "packages/two"]}}})
    );
}

#[test]
fn a_folder_with_an_active_module_inside_or_of_two_kinds_stays_searched() {
    let workspace = |kind, active: &[&str], inactive: &[&str]| Workspace {
        kind,
        active: strings(active),
        inactive: strings(inactive),
        required: vec![],
    };
    let folders = inactive_folders(&[
        workspace(Kind::Go, &["outer/inner"], &["outer", "outer/inn", "both", "alone"]),
        workspace(Kind::Python, &["both"], &[]),
    ]);
    assert_eq!(folders.into_iter().collect::<Vec<_>>(), ["alone", "outer/inn"]);
}

fn add_linked_checkout(fixture: &Fixture, git_folder: &str, go_work: &str) -> Checkout {
    let linked = fixture.0.join("linked");
    let git_folder = fixture.checkout().root.join(git_folder);
    std::fs::create_dir_all(&git_folder).unwrap();
    std::fs::create_dir_all(&linked).unwrap();
    std::fs::write(linked.join("go.work"), go_work).unwrap();
    std::fs::write(linked.join(".git"), format!("gitdir: {}\n", git_folder.display())).unwrap();
    Checkout::new(linked)
}

fn active_go(modules: &Modules, checkout: &Checkout) -> Vec<String> {
    modules.workspaces(checkout).unwrap().remove(0).active
}

#[test]
fn a_projects_worktrees_share_its_selection() {
    let fixture = go_fixture("worktree");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    let worktree = add_linked_checkout(
        &fixture,
        ".git/worktrees/feature",
        "use (\n\t./api\n\t./libs/log\n\t./libs/time\n)\n",
    );

    // `old` isn't on the worktree's branch: a choice made there leaves it as it was.
    modules
        .set_active(&worktree, Kind::Go, Some(strings(&["api"])))
        .unwrap();
    assert_eq!(active_go(&modules, &worktree), ["api"]);
    assert_eq!(active_go(&modules, &checkout), ["api", "old"]);

    modules
        .set_active(&checkout, Kind::Go, Some(strings(&["libs/log"])))
        .unwrap();
    assert_eq!(active_go(&modules, &worktree), ["libs/log"]);
    modules.set_active(&worktree, Kind::Go, None).unwrap();
    assert_eq!(active_go(&modules, &checkout).len(), 4);
}

#[test]
fn a_selection_once_made_for_a_worktree_alone_becomes_its_projects() {
    let fixture = go_fixture("worktree-alone");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    let worktree = add_linked_checkout(&fixture, ".git/worktrees/feature", "use ./api\n");
    std::fs::create_dir_all(fixture.0.join("data")).unwrap();
    let selections = json!({worktree.make_key():{"go": ["api"]}});
    std::fs::write(modules.selections_file(), selections.to_string()).unwrap();
    assert_eq!(active_go(&modules, &checkout), ["api"]);
}

#[test]
fn a_submodule_has_its_own_selection() {
    let fixture = go_fixture("submodule");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    let submodule = add_linked_checkout(&fixture, ".git/modules/linked", "use (\n\t./api\n\t./old\n)\n");
    modules
        .set_active(&submodule, Kind::Go, Some(strings(&["old"])))
        .unwrap();
    assert_eq!(active_go(&modules, &submodule), ["old"]);
    assert_eq!(active_go(&modules, &checkout).len(), 4);
}

#[test]
fn patterns_match_a_folders_name_literally() {
    assert_eq!(escape_pattern("a[1]/{b}*"), "a\\[1\\]/\\{b\\}\\*");
}
