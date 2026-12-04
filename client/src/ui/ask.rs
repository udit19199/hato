use rune::{El, Key, KeyEvent, Tx, col, row, text};
use rune_kit::{Button, ButtonVariant, ControlSize, TextInput};
use serde_json::Value;

use super::App;
use super::theme::Theme;
use crate::protocol::{Ask, Decision};

fn shown(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

pub fn arguments(input: &Value) -> Vec<String> {
    match input {
        Value::Object(fields) => fields.iter().map(|(key, value)| format!("{key}: {}", shown(value))).collect(),
        Value::Null => Vec::new(),
        other => vec![shown(other)],
    }
}

fn button(label: &str, variant: ButtonVariant, key: String, t: &Theme, f: impl Fn(&mut App, &mut Tx) + 'static) -> El {
    Button::new(label).variant(variant).control_size(ControlSize::Small).on_press_tx(f).build(&t.k).key(key)
}

fn choices(ask: &Ask, t: &Theme) -> El {
    let (a, b, c) = (ask.id.clone(), ask.id.clone(), ask.id.clone());
    row()
        .gap(8.0)
        .child(button("Allow", ButtonVariant::Contrast, format!("ask/{}/allow", ask.id), t, move |s, _| s.answer(&a, Decision::Allow)))
        .child(button("Allow for this chat", ButtonVariant::Neutral, format!("ask/{}/allow-chat", ask.id), t, move |s, _| s.answer(&b, Decision::AllowChat)))
        .child(button("Deny", ButtonVariant::Ghost, format!("ask/{}/deny", ask.id), t, move |s, tx| s.open_deny(&c, tx)))
}

fn deny_form(s: &App, ask: &Ask, t: &Theme) -> El {
    let (a, b) = (ask.id.clone(), ask.id.clone());
    let submit = move |s: &mut App, key: &KeyEvent, _: &mut Tx| {
        if key.key == Key::Enter {
            s.answer(&a, Decision::Deny);
            return true;
        }
        false
    };
    let note = TextInput::new(&s.deny_note)
        .label("Note for the bot")
        .placeholder("Say why, or what to do instead (optional)")
        .width(None)
        .on_edit(|s: &mut App| &mut s.deny_note)
        .on_key(submit)
        .build(&t.k)
        .key(format!("ask/{}/note", ask.id))
        .grow(1.0);
    row()
        .w_full()
        .gap(8.0)
        .center_y()
        .on_escape(|s: &mut App, _: &mut Tx| s.close_deny())
        .child(note)
        .child(button("Cancel", ButtonVariant::Ghost, format!("ask/{}/cancel", ask.id), t, |s, _| s.close_deny()))
        .child(button("Deny", ButtonVariant::Danger, format!("ask/{}/send-deny", ask.id), t, move |s, _| s.answer(&b, Decision::Deny)))
}

pub fn card(s: &App, ask: &Ask, t: &Theme) -> El {
    let lines = arguments(&ask.input);
    let denying = s.denying.as_deref() == Some(ask.id.as_str());
    col()
        .key(format!("ask/{}", ask.id))
        .role("group")
        .label(format!("{} asks to use {}", ask.bot, ask.tool))
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .radius(t.k.radius.lg)
        .fill(t.k.c.layer_01)
        .border(1.0, t.k.c.border_base)
        .child(
            row()
                .gap(6.0)
                .child(text(ask.bot.clone()).font(t.name).color(t.muted))
                .child(text(format!("wants to use {}", ask.tool)).font(t.name).color(t.text)),
        )
        .children((!lines.is_empty()).then(|| {
            col().key("arguments").w_full().gap(2.0).children(lines.into_iter().map(|line| text(line).font(t.k.ty.mono).color(t.muted).wrap().w_full().selectable(true)))
        }))
        .child(if denying { deny_form(s, ask, t) } else { choices(ask, t) })
}
