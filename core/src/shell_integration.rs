// The shell's marks for the Commands list (OSC 133 prompt and exit, OSC 7 folder): each shell loads a script after
// the person's own startup files, the way that shell lets one in. A shell it doesn't know runs as herdr-core starts it.
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

const POWERSHELL: &str = include_str!("../shell-integration/ide.ps1");
const SCRIPTS: [(&str, &str); 4] = [
    ("ide.bash", include_str!("../shell-integration/ide.bash")),
    (".zshenv", include_str!("../shell-integration/.zshenv")),
    ("ide.zsh", include_str!("../shell-integration/ide.zsh")),
    ("ide.fish", include_str!("../shell-integration/ide.fish")),
];

/// The folder the scripts are written to.
pub struct ShellIntegration(PathBuf);

impl ShellIntegration {
    pub fn install(folder: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&folder)?;
        for (name, script) in SCRIPTS {
            std::fs::write(folder.join(name), script)?;
        }
        Ok(Self(folder))
    }

    /// `shell`'s command line with the marks, adding what it needs to `env`; `None` for a shell it doesn't know.
    /// A Mac's shells are login ones, as herdr-core starts them; bash's script reads the login files itself.
    pub fn command(&self, shell: &str, env: &mut Map<String, Value>) -> Option<Vec<String>> {
        let script = |name| self.0.join(name).to_string_lossy().into_owned();
        let name = Path::new(shell).file_stem()?.to_string_lossy().to_lowercase();
        let login = cfg!(target_os = "macos").then(|| "-l".to_owned());
        let arguments = match name.as_str() {
            "pwsh" | "powershell" => vec!["-NoExit".into(), "-Command".into(), powershell_command()],
            "bash" => return Some(vec![shell.into(), "--init-file".into(), script("ide.bash")]),
            "zsh" => {
                if let Ok(own) = std::env::var("ZDOTDIR") {
                    env.insert("IDE_USER_ZDOTDIR".into(), own.into());
                }
                env.insert("ZDOTDIR".into(), self.0.to_string_lossy().into_owned().into());
                env.insert("IDE_SHELL_INTEGRATION".into(), script("ide.zsh").into());
                vec![]
            }
            "fish" => vec![
                "--init-command".into(),
                format!("source '{}'", script("ide.fish").replace('\'', "\\'")),
            ],
            _ => return None,
        };
        Some([shell.into()].into_iter().chain(login).chain(arguments).collect())
    }
}

/// ide.ps1 as one line, its comments left out.
fn powershell_command() -> String {
    let lines = POWERSHELL.lines().map(str::trim).filter(|line| !line.starts_with('#'));
    lines.collect::<Vec<_>>().join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn powershell_runs_the_script_as_one_command_and_others_run_as_herdr_core_starts_them() {
        let integration = ShellIntegration(PathBuf::from("marks"));
        let pwsh = integration.command("pwsh.exe", &mut Map::new()).unwrap();
        assert!(
            pwsh[pwsh.len() - 1]
                .starts_with("$global:__ide_user_prompt = $function:prompt; function global:prompt {; $succeeded")
        );
        assert!(!pwsh[pwsh.len() - 1].contains('\n'));
        assert_eq!(integration.command("/usr/bin/nu", &mut Map::new()), None);
    }

    #[test]
    fn zsh_starts_in_the_integration_folder_and_bash_with_its_init_file() {
        let integration = ShellIntegration(PathBuf::from("marks"));
        let mut env = Map::new();
        integration.command("/bin/zsh", &mut env);
        assert_eq!(env["ZDOTDIR"], "marks");
        let bash = integration.command("/bin/bash", &mut Map::new()).unwrap();
        assert_eq!(bash[1], "--init-file");
        assert!(bash[2].ends_with("ide.bash"));
    }
}
