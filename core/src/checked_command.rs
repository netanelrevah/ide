use std::error::Error;
use std::process::{Command, Stdio};

/// A command whose failed exit is an error naming its program.
pub struct CheckedCommand<'a>(pub &'a mut Command);

impl CheckedCommand<'_> {
    /// What it printed to stdout; its stderr goes to the terminal.
    pub fn run(self) -> Result<Vec<u8>, Box<dyn Error>> {
        let program = self.0.get_program().to_string_lossy().into_owned();
        let output = self
            .0
            .stderr(Stdio::inherit())
            .output()
            .map_err(|e| format!("{program}: {e}"))?;
        if output.status.success() {
            Ok(output.stdout)
        } else {
            Err(format!("{program}: {}", output.status).into())
        }
    }
}
