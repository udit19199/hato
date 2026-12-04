use hato::protocol::{Ask, Author, Command, Decision, Event, EventLine, Message, Request, Response, SettingKey, Settings, Snapshot};
use serde_json::{Value, json};

fn round_trip<T: serde::Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug>(value: &T) {
    let text = serde_json::to_string(value).expect("serialises");
    let back: T = serde_json::from_str(&text).expect("parses");
    assert_eq!(&back, value);
}

#[test]
fn requests_put_the_command_beside_the_id() {
    let send = Request { id: 7, command: Command::Send { thread_id: "t1".into(), text: "Hi".into() } };
    assert_eq!(serde_json::to_value(&send).ok(), Some(json!({"id": 7, "cmd": "send", "threadId": "t1", "text": "Hi"})));
    let history = Request { id: 8, command: Command::History { thread_id: "t1".into(), before_seq: None, limit: Some(20) } };
    assert_eq!(serde_json::to_value(&history).ok(), Some(json!({"id": 8, "cmd": "history", "threadId": "t1", "limit": 20})));
    let answer = Request { id: 9, command: Command::Answer { ask_id: "a1".into(), decision: Decision::AllowChat, note: None } };
    assert_eq!(serde_json::to_value(&answer).ok(), Some(json!({"id": 9, "cmd": "answer", "askId": "a1", "decision": "allow_chat"})));
    let routine = Request { id: 10, command: Command::RoutineRun { routine_id: "r1".into() } };
    assert_eq!(serde_json::to_value(&routine).ok(), Some(json!({"id": 10, "cmd": "routine_run", "routineId": "r1"})));
    for command in [
        Command::Snapshot,
        Command::Events,
        Command::Create { bots: vec!["scout".into()], title: None, text: "Hi".into() },
        Command::Stop { thread_id: "t1".into() },
        Command::Delete { thread_id: "t1".into() },
        Command::Members { thread_id: "t1".into(), add: Some(vec!["scribe".into()]), remove: None },
        Command::Mode { thread_id: "t1".into(), mode: hato::protocol::Mode::Auto },
        Command::Routine { routine_id: "r1".into(), enabled: false },
    ] {
        round_trip(&Request { id: 1, command });
    }
}

#[test]
fn a_snapshot_and_its_messages_round_trip() {
    let model = hato::snapshot::chat().model;
    let snapshot = Snapshot { bots: model.bots.clone(), threads: model.threads.clone(), ..Snapshot::default() };
    round_trip(&snapshot);
    for message in model.messages("t1") {
        round_trip(message);
    }
}

#[test]
fn messages_parse_from_the_wire_shape() {
    let wire = json!({
        "id": "m1", "threadId": "t1", "seq": 3, "episodeId": "e1",
        "author": {"kind": "bot", "botId": "scout"}, "kind": "handoff_result",
        "text": "Done", "createdAt": "2026-12-04T09:00:00Z", "extra": true
    });
    let message: Message = serde_json::from_value(wire).expect("parses");
    assert_eq!(message.author, Author::Bot { bot_id: "scout".into() });
}

#[test]
fn fields_the_ui_never_reads_cannot_fail_a_snapshot() {
    let wire = json!({
        "bots": [{"id": "scout", "description": "Finds things."}],
        "threads": [{"id": "t1", "kind": "council", "title": "Trip", "audience": "everyone", "mode": "auto", "members": ["scout"],
            "parentThreadId": 7, "routineId": false, "lastSeq": 2, "lastActivityAt": "2026-12-04T09:00:00Z", "createdAt": null}],
        "routines": [],
        "asks": [{"id": "a1", "threadId": "t1", "bot": "scout", "tool": "ls", "toolKind": "someday"}],
        "running": []
    });
    let snapshot: Snapshot = serde_json::from_value(wire).expect("parses");
    assert_eq!(snapshot.asks[0].input, Value::Null);
    let message = json!({"id": 1, "threadId": "t1", "seq": 3, "episodeId": null, "author": {"kind": "user"}, "kind": "chat", "text": "Hi", "createdAt": "x"});
    assert!(serde_json::from_value::<Message>(message).is_ok());
}

#[test]
fn settings_requests_replies_and_events_use_the_core_shape() {
    let set = Request { id: 11, command: Command::Set { key: SettingKey::Workspace, value: "~/Hato".into() } };
    assert_eq!(serde_json::to_value(&set).ok(), Some(json!({"id": 11, "cmd": "set", "key": "workspace", "value": "~/Hato"})));
    assert_eq!(serde_json::to_value(Request { id: 12, command: Command::Settings }).ok(), Some(json!({"id": 12, "cmd": "settings"})));
    let wire = json!({"workspace": "/w", "model": "", "memory": "", "stateDir": "/s", "models": [{"id": "faux/m", "name": "m", "extra": 1}]});
    let settings: Settings = serde_json::from_value(wire.clone()).expect("parses");
    assert_eq!((settings.state_dir.as_str(), settings.models.len()), ("/s", 1));
    let line: EventLine = serde_json::from_value(json!({"event": {"type": "settings", "threadId": "", "settings": wire}})).expect("parses");
    assert_eq!(line.event, Event::Settings { settings });
}

#[test]
fn responses_carry_a_result_or_an_error() {
    let ok: Response = serde_json::from_value(json!({"id": 1, "ok": true, "result": null})).expect("parses");
    assert_eq!((ok.ok, ok.result), (true, Value::Null));
    let err: Response = serde_json::from_value(json!({"id": 2, "ok": false, "error": "No such thread."})).expect("parses");
    assert_eq!(err.error.as_deref(), Some("No such thread."));
}

#[test]
fn events_parse_and_unknown_ones_are_ignored() {
    let line = r#"{"event":{"type":"tool","threadId":"t1","bot":"scout","run":4,"name":"read","ms":120,"isError":false,"new":1}}"#;
    let parsed: EventLine = serde_json::from_str(line).expect("parses");
    assert_eq!(parsed.event, Event::Tool { thread_id: "t1".into(), bot: "scout".into(), run: 4, name: "read".into(), ms: 120.0, is_error: false });
    assert!(serde_json::from_str::<EventLine>(r#"{"event":{"type":"weather","threadId":"t1","sky":"grey"}}"#).is_err());
    let routines: EventLine = serde_json::from_str(r#"{"event":{"type":"routines","threadId":"","routines":[{"id":"r1","description":"d","enabled":true}]}}"#).expect("parses");
    assert!(matches!(routines.event, Event::Routines { routines } if routines.len() == 1));
    let deleted: EventLine = serde_json::from_str(r#"{"event":{"type":"thread","threadId":"t1"}}"#).expect("parses");
    assert_eq!(deleted.event, Event::Thread { thread_id: "t1".into(), thread: None });
    let end: EventLine = serde_json::from_str(r#"{"event":{"type":"run_end","threadId":"t1","bot":"scout","run":4}}"#).expect("parses");
    assert_eq!(end.event, Event::RunEnd { thread_id: "t1".into(), bot: "scout".into(), run: 4, error: None });
    let lean: EventLine = serde_json::from_str(r#"{"event":{"type":"tool","threadId":"t1","bot":"scout","run":4,"name":"read"}}"#).expect("parses");
    assert_eq!(lean.event, Event::Tool { thread_id: "t1".into(), bot: "scout".into(), run: 4, name: "read".into(), ms: 0.0, is_error: false });
    let ask = r#"{"event":{"type":"ask","threadId":"t1","bot":"scout","run":-1,"id":"a1","tool":"ls","toolKind":"later"}}"#;
    assert!(matches!(serde_json::from_str::<EventLine>(ask).map(|l| l.event), Ok(Event::Ask(Ask { input: Value::Null, .. }))));
    for event in [
        Event::Message { message: hato::snapshot::chat().model.messages("t1")[1].clone() },
        Event::Bots { bots: hato::snapshot::chat().model.bots },
        Event::Ask(Ask { thread_id: "t1".into(), bot: "scout".into(), id: "a1".into(), tool: "send_mail".into(), input: json!({"to": "x"}) }),
    ] {
        round_trip(&EventLine { event });
    }
}
