use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use hato::conn::{Conn, Feed};
use hato::model::Model;
use hato::protocol::{Author, Command, Event, Message};
use serde_json::{Value, json};

type Listeners = Arc<Mutex<Vec<UnixStream>>>;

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

fn serve(stream: UnixStream, listeners: Listeners) {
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
            Some("snapshot") => write(
                &mut out,
                json!({"id": id, "ok": true, "result": {
                    "bots": [{"id": "scout", "description": "Finds things."}],
                    "threads": [thread_json()], "routines": [], "asks": [], "running": []
                }}),
            ),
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

fn start_core(path: &Path) {
    let _ = std::fs::remove_file(path);
    let listener = UnixListener::bind(path).expect("bind fake core");
    let listeners: Listeners = Arc::default();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let listeners = listeners.clone();
            std::thread::spawn(move || serve(stream, listeners));
        }
    });
}

fn next(feeds: &Receiver<Feed>) -> Feed {
    feeds.recv_timeout(Duration::from_secs(5)).expect("a feed within five seconds")
}

#[test]
fn connect_snapshot_send_and_stream_end_in_the_right_model() {
    let path = Path::new("target/tmp/fake-core.sock");
    std::fs::create_dir_all("target/tmp").expect("tmp dir");
    start_core(path);
    let conn = Arc::new(Conn::new(path));
    let (tx, feeds) = channel();
    conn.clone().watch(move |feed| {
        let _ = tx.send(feed);
    });

    let mut model = Model::default();
    match next(&feeds) {
        Feed::Up(snapshot) => model.load(snapshot),
        _ => panic!("the first feed is the snapshot"),
    }
    assert_eq!(model.thread("t1").map(|t| t.title.as_str()), Some("Trip"));

    let sent: Message = conn.request(Command::Send { thread_id: "t1".into(), text: "Hi".into() }).expect("send answers");
    model.add_message(sent);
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
    let messages: Vec<(Author, &str)> = model.messages("t1").iter().map(|m| (m.author.clone(), m.text.as_str())).collect();
    assert_eq!(messages, vec![(Author::User, "Hi"), (Author::Bot { bot_id: "scout".into() }, "Hello")]);
    assert_eq!(model.messages("t1")[0].id, "m1");

    let refused = conn.request::<()>(Command::Delete { thread_id: "t1".into() });
    assert_eq!(refused, Err("Unknown command.".to_string()));
}

#[test]
fn a_missing_core_reports_down_and_requests_fail_plainly() {
    let path = Path::new("target/tmp/no-core.sock");
    let _ = std::fs::remove_file(path);
    let conn = Arc::new(Conn::new(path));
    let (tx, feeds) = channel();
    conn.clone().watch(move |feed| {
        let _ = tx.send(feed);
    });
    assert!(matches!(next(&feeds), Feed::Down));
    assert_eq!(conn.request::<()>(Command::Stop { thread_id: "t1".into() }), Err("Core is not running.".to_string()));
}
