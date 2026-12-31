use crate::mcp_server::PORT;
use serde_json::{Value, json};
use std::io::{BufRead, Error, Read, Result, Write};
use std::net::TcpStream;
use std::time::Duration;

const ANSWER_TIMEOUT: Duration = Duration::from_secs(30);

pub fn run() -> Result<()> {
    Bridge::from_environment()
        .ok_or_else(|| Error::other("IDE_MCP_URL isn't an http URL"))?
        .relay(std::io::stdin().lock(), std::io::stdout().lock())
}

pub struct Bridge {
    address: String,
    path: String,
    token: String,
}

impl Bridge {
    pub fn from_environment() -> Option<Self> {
        let url = std::env::var("IDE_MCP_URL").unwrap_or_else(|_| format!("http://127.0.0.1:{PORT}/mcp"));
        Self::new(&url, std::env::var("IDE_MCP_TOKEN").unwrap_or_default())
    }

    pub fn new(url: &str, token: String) -> Option<Self> {
        let (address, path) = url.strip_prefix("http://")?.split_once('/')?;
        Some(Self {
            address: address.into(),
            path: path.into(),
            token,
        })
    }

    fn relay(&self, input: impl BufRead, mut output: impl Write) -> Result<()> {
        for line in input.lines() {
            if let Some(answer) = self.answer(&line?) {
                writeln!(output, "{answer}")?;
                output.flush()?;
            }
        }
        Ok(())
    }

    pub fn answer(&self, message: &str) -> Option<String> {
        let id = serde_json::from_str::<Value>(message).ok()?.get("id")?.clone();
        Some(self.post(message).unwrap_or_else(|e| {
            let error = json!({"code": -32000, "message": format!("the IDE didn't answer: {e}")});
            json!({"jsonrpc": "2.0", "id": id, "error": error}).to_string()
        }))
    }

    fn post(&self, message: &str) -> Result<String> {
        let Self { address, path, token } = self;
        let mut stream = TcpStream::connect(address)?;
        stream.set_read_timeout(Some(ANSWER_TIMEOUT))?;
        let length = message.len();
        // In one write: a refusal closes the connection, and a body still on its way would reset it, the answer lost.
        let request = format!(
            "POST /{path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\nAuthorization: Bearer {token}\r\n\
             Content-Type: application/json\r\nContent-Length: {length}\r\n\r\n{message}"
        );
        stream.write_all(request.as_bytes())?;
        let mut response = String::new();
        stream.read_to_string(&mut response)?;
        match response.split_once("\r\n\r\n") {
            Some((head, body)) if head.starts_with("HTTP/1.1 200") => Ok(body.into()),
            _ => Err(Error::other(
                response.lines().next().unwrap_or("no response").to_owned(),
            )),
        }
    }
}

#[cfg(test)]
#[path = "mcp_stdio_tests.rs"]
mod tests;
