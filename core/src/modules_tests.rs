use super::*;

struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str, files: &[(&str, &str)]) -> Self {
        let folder = std::env::temp_dir().join(format!("ide-modules-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let fixture = Self(folder);
        for (path, text) in files {
            let path = fixture.checkout().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        fixture
    }

    fn checkout(&self) -> PathBuf {
        self.0.join("checkout")
    }

    fn modules(&self) -> Modules {
        Modules::new(self.0.join("data"))
    }

    fn quoted(&self, path: &str) -> String {
        quote_path(&self.checkout().join(path))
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

#[test]
fn a_worktree_starts_with_its_projects_selection() {
    let fixture = go_fixture("worktree");
    let (modules, checkout) = (fixture.modules(), fixture.checkout());
    let worktree = fixture.0.join("worktree");
    std::fs::create_dir_all(checkout.join(".git/worktrees/feature")).unwrap();
    std::fs::create_dir_all(&worktree).unwrap();
    std::fs::copy(checkout.join("go.work"), worktree.join("go.work")).unwrap();
    let git_folder = checkout.join(".git/worktrees/feature");
    std::fs::write(worktree.join(".git"), format!("gitdir: {}\n", git_folder.display())).unwrap();
    let active = |checkout: &Path| modules.workspaces(checkout).unwrap().remove(0).active;

    modules
        .set_active(&checkout, Kind::Go, Some(strings(&["api"])))
        .unwrap();
    assert_eq!(active(&worktree), ["api"]);
    modules.set_active(&worktree, Kind::Go, None).unwrap();
    assert_eq!(active(&worktree).len(), 4);
    assert_eq!(active(&checkout), ["api"]);
}

#[test]
fn patterns_match_a_folders_name_literally() {
    assert_eq!(escape_pattern("a[1]/{b}*"), "a\\[1\\]/\\{b\\}\\*");
}
