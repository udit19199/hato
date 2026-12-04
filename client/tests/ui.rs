use hato::snapshot;
use hato::ui::{self, App, Link};
use rune::{Env, Runtime};

fn mount(state: App) -> Runtime<App> {
    let mut rt = Runtime::new(state, ui::view, (1100.0, 720.0), Env::new(true, 1.0));
    rt.frame(0.0);
    rt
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
    assert!(elements.iter().any(|e| e.role == "textbox" && e.label.as_deref() == Some("Message") && e.focusable));
}
