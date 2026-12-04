use hato::conn::Feed;
use hato::model::RunError;
use hato::protocol::{Event, Snapshot};
use hato::snapshot;
use hato::ui::ask::arguments;
use hato::ui::{self, App, Link, Strip};
use rune::{Env, Key, KeyEvent, Runtime, Tx};
use serde_json::json;

fn feed(rt: &mut Runtime<App>, feed: Feed) {
    rt.update(move |s, tx| s.feed(feed, tx));
    rt.frame(1.0);
}

fn escape(rt: &mut Runtime<App>) {
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    rt.frame(2.0);
}

fn focused(rt: &Runtime<App>) -> Option<String> {
    rt.elements().into_iter().find(|e| e.focused).and_then(|e| e.key)
}

fn snapshot_of(s: &App) -> Snapshot {
    Snapshot { bots: s.model.bots.clone(), threads: s.model.threads.clone(), routines: s.model.routines.clone(), asks: s.model.asks.clone(), running: Vec::new() }
}

fn mount(state: App) -> Runtime<App> {
    let mut rt = Runtime::new(state, ui::view, (1100.0, 720.0), Env::new(true, 1.0));
    rt.frame(0.0);
    rt
}

fn press(rt: &mut Runtime<App>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("{key} is on screen"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(1.0);
}

fn read<T>(rt: &mut Runtime<App>, f: impl FnOnce(&App) -> T) -> T {
    let mut out = None;
    rt.update(|s, _| out = Some(f(s)));
    out.expect("update runs")
}

fn named(rt: &Runtime<App>, key: &str) -> Option<(&'static str, String)> {
    rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).map(|e| (e.role, e.label.clone().unwrap_or_default()))
}

#[test]
fn a_down_core_shows_one_line_at_the_top() {
    let mut state = snapshot::chat();
    state.link = Link::Down("Core sent something this version cannot read: missing field".into());
    let rt = mount(state);
    let banner = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("banner")).expect("banner shows");
    assert_eq!(banner.label.as_deref(), Some("Core sent something this version cannot read: missing field"));
    assert_eq!(banner.rect[1], 0.0);
    assert!(mount(snapshot::chat()).find("banner").is_none());
}

#[test]
fn every_control_has_a_role_and_a_label() {
    let rt = mount(snapshot::new_chat());
    let elements = rt.elements();
    let named = |key: &str| elements.iter().find(|e| e.key.as_deref() == Some(key)).map(|e| (e.role, e.label.clone().unwrap_or_default()));
    assert_eq!(named("new-chat"), Some(("button", "New chat".into())));
    assert_eq!(named("send"), Some(("button", "Send".into())));
    assert_eq!(named("bot/scribe"), Some(("checkbox", "scribe".into())));
    assert_eq!(named("thread/t2"), Some(("listitem", "Weekly review, scribe, ledger".into())));
    assert_eq!(named("routines-row"), Some(("listitem", "Routines, 0 on".into())));
    assert!(elements.iter().any(|e| e.role == "textbox" && e.label.as_deref() == Some("Message") && e.focusable));
}

#[test]
fn the_chat_header_holds_mode_members_and_delete() {
    let rt = mount(snapshot::chat());
    assert_eq!(named(&rt, "mode"), Some(("radiogroup", "Access".into())));
    assert_eq!(named(&rt, "members"), Some(("button", "Members".into())));
    assert_eq!(named(&rt, "delete"), Some(("button", "Delete".into())));
    let radios: Vec<String> = rt.elements().into_iter().filter(|e| e.role == "radio").filter_map(|e| e.label).collect();
    assert_eq!(radios, ["Supervised", "Auto", "Full access"]);
}

#[test]
fn delete_asks_first_then_removes_the_chat() {
    let mut rt = mount(snapshot::chat());
    press(&mut rt, "delete");
    assert_eq!(read(&mut rt, |s| s.strip), Strip::ConfirmDelete);
    assert_eq!(named(&rt, "delete/confirm"), Some(("button", "Delete chat".into())));
    press(&mut rt, "delete/cancel");
    assert_eq!(read(&mut rt, |s| s.strip), Strip::Closed);
    press(&mut rt, "delete");
    press(&mut rt, "delete/confirm");
    assert_eq!(read(&mut rt, |s| (s.selected.clone(), s.model.thread("t1").is_some(), s.strip)), (None, false, Strip::Closed));
}

#[test]
fn members_open_a_strip_of_bots() {
    let mut rt = mount(snapshot::chat());
    press(&mut rt, "members");
    assert_eq!(read(&mut rt, |s| s.strip), Strip::Members);
    assert_eq!(named(&rt, "member/scribe"), Some(("checkbox", "scribe".into())));
    press(&mut rt, "members");
    assert_eq!(read(&mut rt, |s| s.strip), Strip::Closed);
}

#[test]
fn an_ask_shows_readable_arguments_and_deny_takes_a_note() {
    assert_eq!(arguments(&json!({"path": "a.md", "lines": 3, "tags": ["x"]})), ["lines: 3", "path: a.md", "tags: [\"x\"]"]);
    assert_eq!(arguments(&json!("ls -la")), ["ls -la"]);
    assert!(arguments(&json!(null)).is_empty());
    let mut rt = mount(snapshot::ask());
    assert_eq!(named(&rt, "ask/a1"), Some(("alert", "scout asks to use write".into())));
    assert_eq!(named(&rt, "ask/a1/allow-chat"), Some(("button", "Allow for this chat".into())));
    press(&mut rt, "ask/a1/deny");
    assert_eq!(read(&mut rt, |s| s.denying.clone()), Some("a1".to_string()));
    assert!(rt.elements().iter().any(|e| e.role == "textbox" && e.label.as_deref() == Some("Note for the bot")));
    press(&mut rt, "ask/a1/send-deny");
    assert_eq!(read(&mut rt, |s| (s.denying.clone(), s.model.asks.len())), (None, 0));
}

#[test]
fn allow_answers_and_removes_the_card() {
    let mut rt = mount(snapshot::ask());
    press(&mut rt, "ask/a1/allow");
    assert_eq!(read(&mut rt, |s| s.model.asks.len()), 0);
    assert!(rt.find("ask/a1").is_none());
}

#[test]
fn the_sidebar_opens_routines_and_a_chat_closes_them() {
    let mut rt = mount(snapshot::chat());
    press(&mut rt, "routines-row");
    assert!(read(&mut rt, |s| s.routines));
    assert!(rt.find("routines/empty").is_some());
    press(&mut rt, "thread/t2");
    assert_eq!(read(&mut rt, |s| (s.routines, s.selected.clone())), (false, Some("t2".to_string())));
    let rt = mount(snapshot::routines());
    assert_eq!(named(&rt, "routine/renewals/on"), Some(("switch", "Run renewals on its schedule".into())));
    assert_eq!(named(&rt, "routine/renewals/run"), Some(("button", "Run now".into())));
}

#[test]
fn a_run_error_shows_under_the_bot_with_retry() {
    let mut rt = mount(snapshot::run_error());
    assert_eq!(named(&rt, "retry"), Some(("button", "Retry".into())));
    press(&mut rt, "retry");
    assert_eq!(read(&mut rt, |s| s.model.errors.clone()), Vec::<RunError>::new());
}

#[test]
fn older_messages_show_a_loader_only_when_there_are_some() {
    assert_eq!(named(&mount(snapshot::older()), "older"), Some(("status", "Loading earlier messages".into())));
    assert!(mount(snapshot::chat()).find("older").is_none());
}

#[test]
fn choosing_a_chat_closes_strips_and_deny_notes() {
    let mut s = snapshot::deny();
    s.strip = Strip::Members;
    let mut tx = Tx::default();
    s.select("t2".into(), &mut tx);
    assert_eq!((s.strip, s.denying, s.routines), (Strip::Closed, None, false));
}

#[test]
fn a_dropped_socket_ends_runs_and_asks() {
    let mut state = snapshot::streaming();
    state.model.asks = snapshot::ask().model.asks;
    let mut rt = mount(state);
    assert!(rt.find("stop").is_some() && rt.find("ask/a1").is_some());
    feed(&mut rt, Feed::Down("Core is not running.".into()));
    assert!(rt.find("stop").is_none());
    assert!(rt.find("ask/a1").is_none());
    assert!(rt.find("working").is_none());
    assert!(read(&mut rt, |s| s.model.runs.is_empty() && s.model.asks.is_empty()));
}

#[test]
fn reconnecting_keeps_the_screen_the_user_is_on() {
    for (name, scene) in [("new chat", snapshot::new_chat as fn() -> App), ("routines", snapshot::routines), ("members", snapshot::members), ("deny", snapshot::deny)] {
        let mut rt = mount(scene());
        let before = read(&mut rt, |s| (s.picking.clone(), s.routines, s.strip, s.denying.clone(), s.selected.clone(), s.draft.text.clone()));
        let snapshot = read(&mut rt, snapshot_of);
        feed(&mut rt, Feed::Down("Core is not running.".into()));
        feed(&mut rt, Feed::Up(snapshot));
        let after = read(&mut rt, |s| (s.picking.clone(), s.routines, s.strip, s.denying.clone(), s.selected.clone(), s.draft.text.clone()));
        assert_eq!(after, before, "{name}");
        assert_eq!(read(&mut rt, |s| s.link.clone()), Link::Up);
    }
}

#[test]
fn a_failed_send_keeps_the_draft_and_shows_why() {
    let mut s = snapshot::chat();
    s.draft = rune::TextEdit::new("Book it");
    s.sent(Err("Core is not running.".into()));
    assert_eq!((s.draft.text.as_str(), s.notice.as_deref()), ("Book it", Some("Core is not running.")));
    let mut s = snapshot::new_chat();
    let mut tx = Tx::default();
    s.created(Err("No such bot.".into()), &mut tx);
    assert_eq!(s.picking, Some(vec!["scribe".to_string()]));
    assert_eq!((s.draft.text.as_str(), s.notice.as_deref()), ("Summarise this week's mail and list anything I owe.", Some("No such bot.")));
    let mut rt = mount(s);
    let notice = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("notice")).map(|e| (e.role, e.text));
    assert_eq!(notice, Some(("alert", Some("No such bot.".into()))));
    assert!(rt.find("new-chat/bots").is_some());
    let message = read(&mut rt, |s| s.model.messages("t1")[0].clone());
    rt.update(move |s, _| s.sent(Ok(message)));
    assert_eq!(read(&mut rt, |s| (s.draft.text.clone(), s.notice.clone())), (String::new(), None));
}

#[test]
fn only_a_failed_history_call_ends_loading_and_a_success_clears_the_notice() {
    let mut s = snapshot::older();
    s.loading_older = true;
    assert_eq!(s.reply::<()>(Err("Mode refused.".into())), None);
    assert_eq!((s.loading_older, s.notice.as_deref()), (true, Some("Mode refused.")));
    assert_eq!(s.reply(Ok(())), Some(()));
    assert_eq!(s.notice, None);
}

#[test]
fn an_ask_for_the_open_chat_takes_focus() {
    let mut rt = mount(snapshot::chat());
    let ask = Event::Ask { thread_id: "t1".into(), bot: "scout".into(), id: "a9".into(), tool: "write".into(), input: json!(null) };
    feed(&mut rt, Feed::Event(ask));
    rt.frame(2.0);
    assert_eq!(named(&rt, "ask/a9"), Some(("alert", "scout asks to use write".into())));
    assert_eq!(focused(&rt).as_deref(), Some("ask/a9/allow"));
    let elsewhere = Event::Ask { thread_id: "t2".into(), bot: "scribe".into(), id: "b1".into(), tool: "write".into(), input: json!(null) };
    feed(&mut rt, Feed::Event(elsewhere));
    rt.frame(3.0);
    assert_eq!(focused(&rt).as_deref(), Some("ask/a9/allow"));
}

#[test]
fn panels_take_focus_and_escape_closes_them() {
    let mut rt = mount(snapshot::chat());
    press(&mut rt, "routines-row");
    assert_eq!(named(&rt, "routines/back"), Some(("button", "Back".into())));
    assert_eq!(focused(&rt).as_deref(), Some("routines/back"));
    escape(&mut rt);
    assert!(!read(&mut rt, |s| s.routines));
    press(&mut rt, "routines-row");
    press(&mut rt, "routines/back");
    assert!(!read(&mut rt, |s| s.routines));
    press(&mut rt, "members");
    assert_eq!(focused(&rt).as_deref(), Some("member/scout"));
    escape(&mut rt);
    assert_eq!(read(&mut rt, |s| s.strip), Strip::Closed);
    press(&mut rt, "delete");
    assert_eq!(focused(&rt).as_deref(), Some("delete/cancel"));
    escape(&mut rt);
    assert_eq!(read(&mut rt, |s| s.strip), Strip::Closed);
}
