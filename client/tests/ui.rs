use hato::model::RunError;
use hato::snapshot;
use hato::ui::ask::arguments;
use hato::ui::{self, App, Link, Strip};
use rune::{Env, Runtime, Tx};
use serde_json::json;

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
    state.link = Link::Down;
    let rt = mount(state);
    let banner = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("banner")).expect("banner shows");
    assert_eq!(banner.label.as_deref(), Some("Core is not running"));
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
    assert_eq!(named(&rt, "ask/a1"), Some(("group", "scout asks to use write".into())));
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
