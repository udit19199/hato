use rune::{El, Key, KeyEvent, Tx, col, row, text};
use rune_kit::{ButtonVariant, TextArea};

use super::{App, Screen};
use super::theme::{CONTROL_HEIGHT, FIELD_LINE_HEIGHT, GUTTER, READING_WIDTH, Theme};

fn on_key(s: &mut App, key: &KeyEvent, tx: &mut Tx) -> bool {
    if key.key == Key::Enter && !key.mods.shift {
        s.send(tx);
        return true;
    }
    false
}

pub fn view(s: &App, t: &Theme) -> El {
    let action = if s.running() {
        t.button("Stop", ButtonVariant::Neutral, "stop", |s, _| s.stop())
    } else {
        let variant = if s.can_send() { ButtonVariant::Contrast } else { ButtonVariant::Neutral };
        rune_kit::Button::new("Send").variant(variant).disabled(!s.can_send()).on_press_tx(|s: &mut App, tx: &mut Tx| s.send(tx)).build(&t.k).key("send")
    };
    let hint = match (&s.screen, s.selected.as_deref().and_then(|id| s.model.thread(id))) {
        (Screen::NewChat(_), _) => "Write the first message".to_string(),
        (_, Some(thread)) => format!("Message {}", thread.title),
        (_, None) => "Message".to_string(),
    };
    let field = TextArea::new(&s.draft)
        .plain()
        .auto_grow(1, 8)
        .width(None)
        .label("Message")
        .placeholder(hint)
        .on_edit(|s: &mut App| &mut s.draft)
        .on_key(on_key)
        .build(&t.k)
        .key("composer-field")
        .grow(1.0)
        .shrink()
        .min_w(0.0);
    let inset = (FIELD_LINE_HEIGHT - CONTROL_HEIGHT) / 2.0;
    let notice = s.notice.as_ref().map(|n| text(n.clone()).key("notice").role("alert").font(t.small).color(t.k.c.danger.fg).px(4.0));
    let frame = row()
        .w_full()
        .padding(4.0)
        .radius(t.k.radius.lg)
        .fill(t.card)
        .border(1.0, t.edge)
        .focus_within_ring(1.0, -1.0, t.focus_edge)
        .child(field)
        .child(row().self_end().pb(inset).pr(inset).child(action));
    col().key("composer").w_full().max_w(READING_WIDTH).self_center().px(GUTTER).pt(8.0).pb(GUTTER).gap(6.0).children(notice).child(frame)
}
