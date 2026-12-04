use rune::{El, Tx, col, row, text};
use rune_kit::{Button, ButtonVariant, Checkbox};

use super::App;
use super::theme::{READING_WIDTH, Theme};

pub fn view(s: &App, picked: &[String], t: &Theme) -> El {
    let bots = col()
        .key("new-chat/bots")
        .role("group")
        .label("Bots")
        .focus_group()
        .w_full()
        .gap(4.0)
        .children(s.model.bots.iter().map(|bot| {
            let id = bot.id.clone();
            row()
                .key(format!("bot-row/{}", bot.id))
                .w_full()
                .px(12.0)
                .py(10.0)
                .radius(t.k.radius.md)
                .border(1.0, t.line)
                .child(
                    Checkbox::new(picked.contains(&bot.id))
                        .label(bot.id.clone())
                        .description(bot.description.clone())
                        .on_toggle(move |s: &mut App| s.toggle_bot(&id))
                        .build(&t.k)
                        .key(format!("bot/{}", bot.id)),
                )
        }));
    let empty = s.model.bots.is_empty().then(|| text("No bots found. Add one under .agents/bots in the workspace.").font(t.meta).color(t.faint));
    let close = Button::new("Cancel").variant(ButtonVariant::Ghost).on_press(|s: &mut App| s.close_new_chat()).build(&t.k).key("new-chat/cancel");
    col()
        .key("new-chat")
        .role("dialog")
        .label("New chat")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .on_escape(|s: &mut App, _: &mut Tx| s.close_new_chat())
        .child(
            col()
                .w_full()
                .max_w(READING_WIDTH)
                .self_center()
                .px(24.0)
                .pt(40.0)
                .gap(20.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .child(
                            col()
                                .grow(1.0)
                                .gap(4.0)
                                .child(text("New chat").font(t.heading).color(t.text))
                                .child(text("Pick one or more bots, then write the first message.").font(t.meta).color(t.muted)),
                        )
                        .child(close),
                )
                .child(bots)
                .children(empty),
        )
}
