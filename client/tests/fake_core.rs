use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use hato::conn::{Conn, Feed, REPLY_TIMEOUT};
use hato::protocol::Command;
use serde_json::{Value, json};

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Dir {
        let dir = std::env::temp_dir().join(format!("hato-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        Dir(dir)
    }

    fn socket(&self) -> PathBuf {
        self.0.join("c.sock")
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn write(stream: &mut UnixStream, value: Value) {
    let mut line = value.to_string();
    line.push('\n');
    stream.write_all(line.as_bytes()).expect("fake core writes");
}

fn serve(stream: UnixStream, snapshot: Value) {
    let mut out = stream.try_clone().expect("clone");
    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else { return };
        let request: Value = serde_json::from_str(&line).expect("json request");
        let id = request["id"].clone();
        match request["cmd"].as_str() {
            Some("events") => write(&mut out, json!({"id": id, "ok": true, "result": null})),
            Some("snapshot") => write(&mut out, json!({"id": id, "ok": true, "result": snapshot})),
            Some("stop") => {}
            _ => write(&mut out, json!({"id": id, "ok": false, "error": "Unknown command."})),
        }
    }
}

fn start_core(path: &PathBuf, snapshot: Value) {
    let listener = UnixListener::bind(path).expect("bind fake core");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let snapshot = snapshot.clone();
            std::thread::spawn(move || serve(stream, snapshot));
        }
    });
}

#[test]
fn an_unreadable_snapshot_reports_why() {
    let dir = Dir::new("garbled");
    start_core(&dir.socket(), json!({"bots": "none", "threads": [], "routines": [], "asks": [], "running": []}));
    let conn = Arc::new(Conn::new(&dir.socket(), REPLY_TIMEOUT));
    let (tx, feeds) = channel();
    conn.watch(move |feed| {
        let _ = tx.send(feed);
    });
    match feeds.recv_timeout(Duration::from_secs(5)).expect("a feed within five seconds") {
        Feed::Down(reason) => assert!(reason.starts_with("Core sent something this version cannot read: invalid type"), "{reason}"),
        _ => panic!("a snapshot that does not parse is not shown as up"),
    }
}

#[test]
fn a_silent_core_fails_the_call_instead_of_blocking_the_next() {
    let dir = Dir::new("silent");
    start_core(&dir.socket(), json!({"bots": [], "threads": [], "routines": [], "asks": [], "running": []}));
    let conn = Arc::new(Conn::new(&dir.socket(), Duration::from_millis(200)));
    let began = Instant::now();
    assert_eq!(conn.request::<()>(Command::Stop { thread_id: "t1".into() }), Err("The core did not reply within 200ms.".to_string()));
    let snapshot: Result<Value, String> = conn.request(Command::Snapshot);
    assert!(snapshot.is_ok());
    assert!(began.elapsed() < Duration::from_secs(2));
}
