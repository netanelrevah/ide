// The lane the desktop app updates from, kept in the app data dir: the panel's settings and `ide self update` set it.
use crate::app::App;

const LANE_FILE: &str = "update-lane";

/// A lane also gets the newer builds of the lanes above it: CI copies a release's latest.json to every lower lane.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Lane {
    #[default]
    Stable,
    Beta,
    Canary,
}

impl Lane {
    /// Stable is GitHub's latest release, which skips prereleases; beta and canary are fixed-tag prereleases holding
    /// only their latest.json.
    pub fn endpoint(self) -> &'static str {
        match self {
            Lane::Stable => "https://github.com/netanelrevah/ide/releases/latest/download/latest.json",
            Lane::Beta => "https://github.com/netanelrevah/ide/releases/download/beta/latest.json",
            Lane::Canary => "https://github.com/netanelrevah/ide/releases/download/canary/latest.json",
        }
    }

    pub fn load(app: &App) -> Lane {
        std::fs::read_to_string(app.data_file(LANE_FILE))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save(self, app: &App) -> std::io::Result<()> {
        let file = app.data_file(LANE_FILE);
        std::fs::create_dir_all(file.parent().expect("file in app data dir"))?;
        std::fs::write(file, serde_json::to_string(&self)?)
    }
}
