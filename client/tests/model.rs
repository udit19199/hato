use hato::model::{Model, RunError, ToolUse};
use hato::protocol::{Ask, Author, Bot, Event, Message, MessageKind, Routine, Running, Snapshot};
use hato::snapshot;
use serde_json::json;

fn delta(text: &str) -> Event {
    Event::Delta { thread_id: "t1".into(), bot: "scout".into(), run: 1, text: text.into() }
}

fn start() -> Event {
    Event::RunStart { thread_id: "t1".into(), bot: "scout".into(), run: 1 }
}

fn end(error: Option<&str>) -> Event {
    Event::RunEnd { thread_id: "t1".into(), bot: "scout".into(), run: 1, error: error.map(str::to_string) }
}

fn message(seq: u64, author: Author, text: &str) -> Message {
    Message { thread_id: "t1".into(), seq, author, kind: MessageKind::Chat, text: text.into(), created_at: format!("2026-12-04T10:00:{seq:02}Z") }
}

fn scout() -> Author {
    Author::Bot { bot_id: "scout".into() }
}

fn base() -> Model {
    snapshot::chat().model
}

fn texts(model: &Model) -> Vec<&str> {
    model.messages("t1").iter().map(|m| m.text.as_str()).collect()
}

fn seqs(model: &Model) -> Vec<u64> {
    model.messages("t1").iter().map(|m| m.seq).collect()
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
fn the_final_reply_shows_once_and_moves_the_thread_up() {
    let mut m = base();
    let before = m.messages("t1").len();
    m.apply(start());
    m.apply(delta("Hello"));
    m.apply(Event::Message { message: message(5, scout(), "Hello there") });
    assert!(!m.is_running("t1"));
    m.apply(end(None));
    m.apply(Event::Idle { thread_id: "t1".into() });
    m.history("t1", vec![message(5, scout(), "Hello there")]);
    assert_eq!(m.messages("t1").len(), before + 1);
    assert_eq!(texts(&m).last(), Some(&"Hello there"));
    assert_eq!(m.thread("t1").map(|t| (t.last_seq, t.last_activity_at.as_str())), Some((5, "2026-12-04T10:00:05Z")));
    assert!(m.errors.is_empty());
}

#[test]
fn a_run_error_is_kept_until_the_next_user_message() {
    let mut m = base();
    m.apply(start());
    m.apply(end(Some("The model timed out.")));
    assert_eq!(m.errors_in("t1").collect::<Vec<_>>(), [&RunError { thread_id: "t1".into(), bot: "scout".into(), text: "The model timed out.".into() }]);
    assert!(!m.is_running("t1"));
    assert_eq!(m.last_user_text("t1"), Some("Which one is closest to a tram stop?"));
    m.apply(Event::Message { message: message(5, Author::User, "Which one is closest to a tram stop?") });
    assert_eq!(m.errors_in("t1").count(), 0);
}

#[test]
fn a_new_run_of_the_same_bot_clears_its_error() {
    let mut m = base();
    m.apply(end(Some("Failed.")));
    m.apply(start());
    assert_eq!(m.errors_in("t1").count(), 0);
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
    m.apply(end(Some("Failed.")));
    m.apply(Event::Thread { thread_id: "t1".into(), thread: None });
    assert!(m.thread("t1").is_none());
    assert!(m.messages("t1").is_empty());
    assert!(m.errors.is_empty());
}

#[test]
fn the_user_message_from_send_and_its_event_merge() {
    let sent = message(5, Author::User, "Thanks");
    let event = Event::Message { message: sent.clone() };
    let mut first = base();
    first.receive(sent.clone());
    first.apply(event.clone());
    let mut second = base();
    second.apply(event);
    second.receive(sent);
    assert_eq!(first.messages("t1"), second.messages("t1"));
    assert_eq!(first.messages("t1").len(), 5);
}

#[test]
fn an_older_page_goes_in_front() {
    let mut m = base();
    let all = m.messages("t1").to_vec();
    m.messages.clear();
    m.history("t1", all[2..].to_vec());
    assert!(m.has_older("t1"));
    m.older("t1", all[..2].to_vec());
    assert_eq!(m.messages("t1"), all.as_slice());
    assert!(!m.has_older("t1"));
}

#[test]
fn loading_history_keeps_live_runs_and_errors() {
    let mut m = base();
    m.apply(start());
    m.apply(delta("Hel"));
    m.apply(Event::Tool { thread_id: "t1".into(), bot: "scout".into(), run: 1, name: "read".into(), ms: 1.0, is_error: false });
    m.apply(Event::RunEnd { thread_id: "t1".into(), bot: "scribe".into(), run: 2, error: Some("Failed.".into()) });
    let before = (m.runs.clone(), m.errors.clone());
    m.history("t1", vec![message(3, Author::User, "x"), message(4, scout(), "y"), message(5, Author::User, "z")]);
    m.older("t1", vec![message(1, scout(), "w")]);
    assert_eq!((m.runs.clone(), m.errors.clone()), before);
}

#[test]
fn a_newest_page_after_a_gap_replaces_the_held_messages() {
    let mut m = base();
    m.history("t1", vec![message(60, Author::User, "later"), message(61, scout(), "reply")]);
    assert_eq!(seqs(&m), [60, 61]);
    assert!(m.has_older("t1"));
    m.history("t1", vec![message(61, scout(), "reply"), message(62, Author::User, "next")]);
    assert_eq!(seqs(&m), [60, 61, 62]);
}

#[test]
fn events_and_late_replies_for_a_deleted_thread_are_ignored() {
    let mut m = base();
    m.apply(Event::Thread { thread_id: "t1".into(), thread: None });
    m.apply(start());
    m.apply(delta("late"));
    m.apply(Event::Tool { thread_id: "t1".into(), bot: "scout".into(), run: 1, name: "read".into(), ms: 1.0, is_error: false });
    m.apply(end(Some("late")));
    m.apply(Event::Idle { thread_id: "t1".into() });
    m.apply(Event::Ask(Ask { thread_id: "t1".into(), bot: "scout".into(), id: "a1".into(), tool: "write".into(), input: json!(null) }));
    m.apply(Event::Message { message: message(5, scout(), "late") });
    m.history("t1", vec![message(1, Author::User, "late")]);
    m.older("t1", vec![message(1, Author::User, "late")]);
    assert!(m.runs.is_empty() && m.errors.is_empty() && m.asks.is_empty() && !m.messages.contains_key("t1"));
}

#[test]
fn a_lost_connection_clears_runs_and_asks() {
    let mut m = base();
    m.apply(start());
    m.apply(Event::Ask(Ask { thread_id: "t1".into(), bot: "scout".into(), id: "a1".into(), tool: "write".into(), input: json!(null) }));
    m.lost();
    assert!(!m.is_running("t1"));
    assert!(m.asks.is_empty());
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
fn asks_arrive_once_and_leave_when_answered_or_the_run_ends() {
    let mut m = base();
    let ask = |id: &str| Event::Ask(Ask { thread_id: "t1".into(), bot: "scout".into(), id: id.into(), tool: "write".into(), input: json!({"path": "notes.md"}) });
    m.apply(ask("a1"));
    m.apply(ask("a1"));
    m.apply(ask("a2"));
    assert_eq!(m.asks_in("t1").count(), 2);
    m.answered("a1");
    assert_eq!(m.asks_in("t1").map(|a| a.id.as_str()).collect::<Vec<_>>(), ["a2"]);
    m.apply(end(None));
    assert_eq!(m.asks_in("t1").count(), 0);
}

#[test]
fn a_settings_event_replaces_the_settings_and_names_the_model() {
    let mut m = base();
    assert_eq!(m.model_name(), Some("Claude Haiku 4.5"));
    assert!(!m.needs_model());
    m.apply(Event::Settings { settings: snapshot::sample_settings("") });
    assert!(m.needs_model());
    assert_eq!(m.model_name(), None);
    m.apply(Event::Settings { settings: snapshot::sample_settings("openai/gpt-5-mini") });
    assert_eq!(m.model_name(), Some("GPT-5 mini"));
    assert!(!Model::default().needs_model());
}

#[test]
fn a_bots_event_replaces_the_bot_list() {
    let mut m = base();
    m.apply(Event::Bots { bots: vec![Bot { id: "atlas".into(), description: "Maps.".into() }] });
    assert_eq!(m.bots.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["atlas"]);
}

#[test]
fn a_routines_event_replaces_the_routine_list() {
    let mut m = snapshot::routines().model;
    let fresh = vec![Routine { id: "renewals".into(), description: "Monthly.".into(), enabled: true }];
    m.apply(Event::Routines { routines: fresh.clone() });
    assert_eq!(m.routines, fresh);
}

#[test]
fn a_routine_switch_changes_only_that_routine() {
    let mut m = snapshot::routines().model;
    m.set_routine("renewals", true);
    assert_eq!(m.routines.iter().map(|r| r.enabled).collect::<Vec<_>>(), [true, true]);
    m.set_routine("morning-brief", false);
    assert_eq!(m.routines.iter().map(|r| r.enabled).collect::<Vec<_>>(), [false, true]);
}
