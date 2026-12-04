use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use hato::conn::{Conn, Feed, REPLY_TIMEOUT};
use hato::model::Model;
use hato::protocol::{Author, Command, Event, Message};
use serde_json::{Value, json};

type Listeners = Arc<Mutex<Vec<UnixStream>>>;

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

fn thread_json() -> Value {
    json!({"id": "t1", "kind": "direct", "title": "Trip", "audience": "private", "mode": "supervised",
        "members": ["scout"], "parentThreadId": null, "routineId": null, "lastSeq": 0,
        "lastActivityAt": "2026-12-04T09:00:00Z", "createdAt": "2026-12-04T09:00:00Z"})
}

fn broadcast(listeners: &Listeners, events: &[Value]) {
    let mut streams = listeners.lock().expect("lock");
    for stream in streams.iter_mut() {
        for event in events {
            write(stream, json!({"event": event}));
        }
    }
}

fn serve(stream: UnixStream, listeners: Listeners, snapshot: Value) {
    let mut out = stream.try_clone().expect("clone");
    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else { return };
        let request: Value = serde_json::from_str(&line).expect("json request");
        let id = request["id"].clone();
        match request["cmd"].as_str() {
            Some("events") => {
                write(&mut out, json!({"id": id, "ok": true, "result": null}));
                listeners.lock().expect("lock").push(out.try_clone().expect("clone"));
            }
            Some("snapshot") => write(&mut out, json!({"id": id, "ok": true, "result": snapshot})),
            Some("settings") => {
                let settings = json!({"workspace": "/w", "model": "faux/m", "memory": "", "stateDir": "/s", "models": [{"id": "faux/m", "name": "m"}]});
                write(&mut out, json!({"id": id, "ok": true, "result": settings}));
            }
            Some("stop") => {}
            Some("send") => {
                let sent = json!({"id": "m1", "threadId": "t1", "seq": 1, "episodeId": "e1", "author": {"kind": "user"},
                    "kind": "chat", "text": request["text"], "createdAt": "2026-12-04T09:01:00Z"});
                let reply = json!({"id": "m2", "threadId": "t1", "seq": 2, "episodeId": "e1", "author": {"kind": "bot", "botId": "scout"},
                    "kind": "chat", "text": "Hello", "createdAt": "2026-12-04T09:01:01Z"});
                write(&mut out, json!({"id": id, "ok": true, "result": sent}));
                broadcast(
                    &listeners,
                    &[
                        json!({"type": "message", "threadId": "t1", "author": "user", "text": sent["text"], "message": sent}),
                        json!({"type": "run_start", "threadId": "t1", "bot": "scout", "run": 1}),
                        json!({"type": "delta", "threadId": "t1", "bot": "scout", "run": 1, "text": "Hel"}),
                        json!({"type": "tool", "threadId": "t1", "bot": "scout", "run": 1, "name": "read", "ms": 120, "isError": false}),
                        json!({"type": "mood", "threadId": "t1"}),
                        json!({"type": "delta", "threadId": "t1", "bot": "scout", "run": 1, "text": "lo"}),
                        json!({"type": "message", "threadId": "t1", "author": "scout", "text": "Hello", "message": reply}),
                        json!({"type": "run_end", "threadId": "t1", "bot": "scout", "run": 1, "text": "Hello"}),
                        json!({"type": "idle", "threadId": "t1"}),
                    ],
                );
            }
            _ => write(&mut out, json!({"id": id, "ok": false, "error": "Unknown command."})),
        }
    }
}

fn start_core(path: &PathBuf, snapshot: Value) {
    let listener = UnixListener::bind(path).expect("bind fake core");
    let listeners: Listeners = Arc::default();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (listeners, snapshot) = (listeners.clone(), snapshot.clone());
            std::thread::spawn(move || serve(stream, listeners, snapshot));
        }
    });
}

fn good_snapshot() -> Value {
    json!({"bots": [{"id": "scout", "description": "Finds things."}], "threads": [thread_json()], "routines": [], "asks": [], "running": []})
}

fn watch(conn: &Arc<Conn>) -> Receiver<Feed> {
    let (tx, feeds) = channel();
    conn.clone().watch(move |feed| {
        let _ = tx.send(feed);
    });
    feeds
}

fn next(feeds: &Receiver<Feed>) -> Feed {
    feeds.recv_timeout(Duration::from_secs(5)).expect("a feed within five seconds")
}

#[test]
fn connect_snapshot_send_and_stream_end_in_the_right_model() {
    let dir = Dir::new("stream");
    start_core(&dir.socket(), good_snapshot());
    let conn = Arc::new(Conn::new(&dir.socket(), REPLY_TIMEOUT));
    let feeds = watch(&conn);

    let mut model = Model::default();
    match next(&feeds) {
        Feed::Up(snapshot) => model.load(snapshot),
        _ => panic!("the first feed is the snapshot"),
    }
    assert_eq!(model.thread("t1").map(|t| t.title.as_str()), Some("Trip"));
    match next(&feeds) {
        Feed::Event(event @ Event::Settings { .. }) => model.apply(event),
        _ => panic!("settings follow the snapshot"),
    }
    assert_eq!(model.model_name(), Some("m"));

    let sent: Message = conn.request(Command::Send { thread_id: "t1".into(), text: "Hi".into() }).expect("send answers");
    model.receive(sent);
    let mut saw_text = None;
    loop {
        match next(&feeds) {
            Feed::Event(Event::Idle { thread_id }) => {
                model.apply(Event::Idle { thread_id });
                break;
            }
            Feed::Event(event) => {
                model.apply(event);
                if let Some(run) = model.runs_in("t1").next() {
                    saw_text = Some((run.text.clone(), run.tools.len()));
                }
            }
            _ => panic!("the core stays up"),
        }
    }

    assert_eq!(saw_text, Some(("Hello".to_string(), 1)));
    assert!(!model.is_running("t1"));
    let messages: Vec<(Author, &str, u64)> = model.messages("t1").iter().map(|m| (m.author.clone(), m.text.as_str(), m.seq)).collect();
    assert_eq!(messages, vec![(Author::User, "Hi", 1), (Author::Bot { bot_id: "scout".into() }, "Hello", 2)]);

    let refused = conn.request::<()>(Command::Delete { thread_id: "t1".into() });
    assert_eq!(refused, Err("Unknown command.".to_string()));
}

#[test]
fn a_missing_core_reports_down_and_requests_fail_plainly() {
    let dir = Dir::new("none");
    let conn = Arc::new(Conn::new(&dir.socket(), REPLY_TIMEOUT));
    let feeds = watch(&conn);
    assert!(matches!(next(&feeds), Feed::Down(reason) if reason == "Core is not running."));
    assert_eq!(conn.request::<()>(Command::Stop { thread_id: "t1".into() }), Err("Core is not running.".to_string()));
}

#[test]
fn an_unreadable_snapshot_reports_why() {
    let dir = Dir::new("garbled");
    start_core(&dir.socket(), json!({"bots": "none", "threads": [], "routines": [], "asks": [], "running": []}));
    let conn = Arc::new(Conn::new(&dir.socket(), REPLY_TIMEOUT));
    let feeds = watch(&conn);
    match next(&feeds) {
        Feed::Down(reason) => assert!(reason.starts_with("Core sent something this version cannot read: invalid type"), "{reason}"),
        _ => panic!("a snapshot that does not parse is not shown as up"),
    }
}

#[test]
fn a_silent_core_fails_the_call_instead_of_blocking_the_next() {
    let dir = Dir::new("silent");
    start_core(&dir.socket(), good_snapshot());
    let conn = Arc::new(Conn::new(&dir.socket(), Duration::from_millis(200)));
    let began = Instant::now();
    assert_eq!(conn.request::<()>(Command::Stop { thread_id: "t1".into() }), Err("The core did not reply within 200ms.".to_string()));
    let snapshot: Result<Value, String> = conn.request(Command::Snapshot);
    assert!(snapshot.is_ok());
    assert!(began.elapsed() < Duration::from_secs(2));
}
