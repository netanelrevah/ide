use super::*;
use std::io::{Cursor, Read};
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

struct Chunks<'bytes>(&'bytes [u8], usize);

impl Read for Chunks<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let size = self.1.min(self.0.len()).min(buffer.len());
        buffer[..size].copy_from_slice(&self.0[..size]);
        self.0 = &self.0[size..];
        Ok(size)
    }
}

fn frames(reader: impl Read) -> Vec<String> {
    let mut reader = BufReader::with_capacity(4, reader);
    std::iter::from_fn(|| read_frame(&mut reader).unwrap())
        .map(|body| String::from_utf8(body).unwrap())
        .collect()
}

#[test]
fn reads_a_header_split_across_reads() {
    assert_eq!(frames(Chunks(b"Content-Length: 2\r\n\r\n{}", 3)), ["{}"]);
}

#[test]
fn reads_two_frames_in_one_read() {
    let bytes = b"Content-Length: 2\r\n\r\n{}content-length:3\r\nContent-Type: x\r\n\r\n[1]";
    assert_eq!(frames(Cursor::new(bytes)), ["{}", "[1]"]);
}

#[test]
fn counts_a_non_ascii_body_in_bytes() {
    let mut bytes = Vec::new();
    write_frame(&mut bytes, "\"שלום\"".as_bytes()).unwrap();
    assert!(bytes.starts_with(b"Content-Length: 10\r\n\r\n"));
    assert_eq!(frames(Cursor::new(bytes)), ["\"שלום\""]);
}

#[test]
fn a_frame_cut_short_is_an_error() {
    let mut reader = BufReader::new(Cursor::new(b"Content-Length: 5\r\n\r\n{}"));
    assert!(read_frame(&mut reader).is_err());
}

#[test]
fn an_unknown_language_has_no_server() {
    let error = LanguageServers::default()
        .start("w", ".", ".", "cobol", |_| {})
        .unwrap_err();
    assert_eq!(error, "no language server for cobol");
}

#[test]
fn ty_answers_initialize() {
    if !on_path("uv") {
        return;
    }
    let servers = LanguageServers::default();
    let (tx, rx) = channel();
    let id = servers
        .start("w", ".", ".", "python", move |e| tx.send(e).unwrap())
        .unwrap();
    let initialize = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"processId":null,"rootUri":null,"capabilities":{}}}"#;
    servers.write(id, initialize.into()).unwrap();
    let answered = loop {
        match rx.recv_timeout(Duration::from_secs(30)) {
            Ok(Event::Message { body }) if body.contains(r#""id":1"#) => break body,
            Ok(Event::Message { .. }) => continue,
            Ok(exit) => panic!("{exit:?}: {:?}", servers.stderr(id)),
            Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => panic!("no answer"),
        }
    };
    assert!(answered.contains("capabilities"), "{answered}");
    servers.kill_all();
    assert!(servers.0.lock().unwrap().is_empty());
}
