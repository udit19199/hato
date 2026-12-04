use rune::{El, Tx, col, row};
use rune_kit::{ButtonVariant, Checkbox};

use super::chat::button;
use super::theme::{GUTTER, READING_WIDTH, STACK_GAP, Theme};
use super::{App, empty_note, page_header};

pub fn view(s: &App, picked: &[String], t: &Theme) -> El {
    let bots = col()
        .key("new-chat/bots")
        .role("group")
        .label("Bots")
        .focus_group()
        .w_full()
        .gap(STACK_GAP)
        .children(s.model.bots.iter().map(|bot| {
            let id = bot.id.clone();
            row()
                .key(format!("bot-row/{}", bot.id))
                .w_full()
                .px(14.0)
                .py(12.0)
                .radius(t.k.radius.lg)
                .border(1.0, t.edge)
                .child(
                    Checkbox::new(picked.contains(&bot.id))
                        .label(bot.id.clone())
                        .description(bot.description.clone())
                        .on_toggle(move |s: &mut App| s.toggle_bot(&id))
                        .build(&t.k)
                        .key(format!("bot/{}", bot.id)),
                )
        }));
    let empty = s.model.bots.is_empty().then(|| empty_note("new-chat/empty", "No bots yet", "Add one under .agents/bots in the workspace.", t));
    let close = button("Cancel", ButtonVariant::Ghost).on_press(|s: &mut App| s.close_new_chat()).build(&t.k).key("new-chat/cancel");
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
                .px(GUTTER)
                .pt(40.0)
                .gap(20.0)
                .child(page_header("New chat", "Pick one or more bots, then write the first message.", close, t))
                .child(bots)
                .children(empty),
        )
}
