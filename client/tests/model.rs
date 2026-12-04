use hato::model::{Model, ToolUse};
use hato::protocol::{Author, Event, Message, MessageKind, Running, Snapshot};
use hato::snapshot;

fn delta(text: &str) -> Event {
    Event::Delta { thread_id: "t1".into(), bot: "scout".into(), run: 1, text: text.into() }
}

fn start() -> Event {
    Event::RunStart { thread_id: "t1".into(), bot: "scout".into(), run: 1 }
}

fn base() -> Model {
    snapshot::chat().model
}

fn texts(model: &Model) -> Vec<&str> {
    model.messages("t1").iter().map(|m| m.text.as_str()).collect()
}

#[test]
fn deltas_append_to_the_running_reply() {
    let mut m = base();
    m.apply(start());
    m.apply(delta("Hel"));
    m.apply(delta("lo"));
    m.apply(Event::Tool { thread_id: "t1".into(), bot: "scout".into(), run: 1, name: "read".into(), ms: 120.0, is_error: false });
    let run = m.runs_in("t1").next().map(|r| (r.text.clone(), r.tools.clone()));
    assert_eq!(run, Some(("Hello".to_string(), vec![ToolUse { name: "read".into(), ms: 120.0, is_error: false }])));
    assert!(m.is_running("t1"));
}

#[test]
fn the_final_reply_shows_once() {
    let mut m = base();
    let before = m.messages("t1").len();
    m.apply(start());
    m.apply(delta("Hello"));
    m.apply(Event::Message { thread_id: "t1".into(), author: "scout".into(), text: "Hello there".into() });
    assert!(!m.is_running("t1"));
    m.apply(Event::RunEnd { thread_id: "t1".into(), bot: "scout".into(), run: 1, text: Some("Hello there".into()), error: None });
    m.apply(Event::Idle { thread_id: "t1".into() });
    assert_eq!(m.messages("t1").len(), before + 1);
    assert_eq!(texts(&m).last(), Some(&"Hello there"));
    assert_eq!(m.messages("t1").last().map(|x| x.author.clone()), Some(Author::Bot { bot_id: "scout".into() }));
}

#[test]
fn run_end_without_a_message_still_posts_the_reply_and_the_error() {
    let mut m = base();
    m.apply(start());
    m.apply(Event::RunEnd { thread_id: "t1".into(), bot: "scout".into(), run: 1, text: Some("Partial".into()), error: Some("The model timed out.".into()) });
    let tail: Vec<&str> = texts(&m).into_iter().rev().take(2).collect();
    assert_eq!(tail, vec!["The model timed out.", "Partial"]);
    assert_eq!(m.messages("t1").last().map(|x| x.author.clone()), Some(Author::System));
}

#[test]
fn idle_clears_every_run_in_the_thread() {
    let mut m = base();
    m.apply(start());
    m.apply(Event::RunStart { thread_id: "t1".into(), bot: "scribe".into(), run: 2 });
    m.apply(Event::RunStart { thread_id: "t2".into(), bot: "ledger".into(), run: 3 });
    m.apply(Event::Idle { thread_id: "t1".into() });
    assert!(!m.is_running("t1"));
    assert!(m.is_running("t2"));
}

#[test]
fn a_thread_event_upserts_and_a_bare_one_deletes() {
    let mut m = base();
    let mut changed = m.thread("t2").cloned().expect("fixture has t2");
    changed.title = "Weekly review, December".into();
    changed.last_activity_at = "2026-12-05T00:00:00Z".into();
    m.apply(Event::Thread { thread_id: "t2".into(), thread: Some(changed) });
    assert_eq!(m.threads_by_activity().first().map(|t| t.title.as_str()), Some("Weekly review, December"));
    m.apply(Event::Thread { thread_id: "t1".into(), thread: None });
    assert!(m.thread("t1").is_none());
    assert!(m.messages("t1").is_empty());
}

#[test]
fn the_user_message_from_send_and_its_event_merge() {
    let sent = Message {
        id: "m9".into(),
        thread_id: "t1".into(),
        seq: 5,
        episode_id: "e1".into(),
        author: Author::User,
        kind: MessageKind::Chat,
        text: "Thanks".into(),
        created_at: "2026-12-04T10:00:00Z".into(),
    };
    let event = Event::Message { thread_id: "t1".into(), author: "user".into(), text: "Thanks".into() };
    let mut first = base();
    first.add_message(sent.clone());
    first.apply(event.clone());
    let mut second = base();
    second.apply(event);
    second.add_message(sent);
    assert_eq!(first.messages("t1"), second.messages("t1"));
    assert_eq!(first.messages("t1").last().map(|m| m.id.as_str()), Some("m9"));
}

#[test]
fn history_keeps_newer_local_messages() {
    let mut m = base();
    m.apply(Event::Message { thread_id: "t1".into(), author: "user".into(), text: "Newer".into() });
    let older = base().messages("t1").to_vec();
    m.history("t1", older);
    assert_eq!(texts(&m).last(), Some(&"Newer"));
}

#[test]
fn a_snapshot_keeps_streamed_text_of_runs_still_running() {
    let mut m = base();
    m.apply(start());
    m.apply(delta("Hello"));
    let snap = Snapshot {
        bots: m.bots.clone(),
        threads: m.threads.clone(),
        running: vec![Running { thread_id: "t1".into(), bot_id: "scout".into(), run: 1 }],
        ..Snapshot::default()
    };
    m.load(snap);
    assert_eq!(m.runs_in("t1").next().map(|r| r.text.as_str()), Some("Hello"));
}

#[test]
fn unknown_events_change_nothing() {
    let mut m = base();
    let before = m.clone();
    m.apply(Event::Unknown);
    assert_eq!(m, before);
}
