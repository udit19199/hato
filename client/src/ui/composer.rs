use rune::{El, Key, KeyEvent, Tx, col, text};
use rune_kit::{Button, ButtonVariant, TextArea};

use super::App;
use super::theme::{READING_WIDTH, Theme};

fn on_key(s: &mut App, key: &KeyEvent, tx: &mut Tx) -> bool {
    if key.key == Key::Enter && !key.mods.shift {
        s.send(tx);
        return true;
    }
    false
}

pub fn view(s: &App, t: &Theme) -> El {
    let button = if s.running() {
        Button::new("Stop").variant(ButtonVariant::Neutral).on_press(|s: &mut App| s.stop()).build(&t.k).key("stop")
    } else {
        Button::new("Send")
            .variant(if s.can_send() { ButtonVariant::Contrast } else { ButtonVariant::Neutral })
            .disabled(!s.can_send())
            .on_press_tx(|s: &mut App, tx: &mut Tx| s.send(tx))
            .build(&t.k)
            .key("send")
    };
    let hint = match (&s.picking, s.selected.as_deref().and_then(|id| s.model.thread(id))) {
        (Some(_), _) => "Write the first message".to_string(),
        (None, Some(thread)) => format!("Message {}", thread.title),
        (None, None) => "Message".to_string(),
    };
    let field = TextArea::new(&s.draft)
        .plain()
        .auto_grow(1, 8)
        .width(None)
        .label("Message")
        .placeholder(hint)
        .on_edit(|s: &mut App| &mut s.draft)
        .on_key(on_key)
        .trailing(button.offset(0.0, -2.0))
        .build(&t.k)
        .key("composer-field");
    let notice = s.notice.as_ref().map(|n| text(n.clone()).key("notice").role("alert").font(t.meta).color(t.k.c.danger.fg).px(4.0));
    col()
        .key("composer")
        .w_full()
        .max_w(READING_WIDTH)
        .self_center()
        .px(24.0)
        .pt(8.0)
        .pb(20.0)
        .gap(6.0)
        .children(notice)
        .child(col().w_full().padding(4.0).radius(t.k.radius.lg).fill(t.k.c.layer_01).border(1.0, t.k.c.border_base).child(field))
}
