use rune::{El, col, row};
use rune_kit::Checkbox;

use super::App;
use super::theme::{STACK_GAP, Theme};

pub fn view(s: &App, picked: &[String], t: &Theme) -> El {
    let bots = col().key("new-chat/bots").role("group").label("Bots").focus_group().w_full().gap(STACK_GAP).children(s.model.bots.iter().map(|bot| {
        let id = bot.id.clone();
        let check = Checkbox::new(picked.contains(&bot.id)).label(bot.id.clone()).description(bot.description.clone()).on_toggle(move |s: &mut App| s.toggle_bot(&id));
        t.framed(row()).key(format!("bot-row/{}", bot.id)).child(check.build(&t.k).key(format!("bot/{}", bot.id)))
    }));
    let empty = s.model.bots.is_empty().then(|| t.empty_note("new-chat/empty", "No bots yet", "Add one under .agents/bots in the workspace."));
    t.page("new-chat", "dialog", "New chat", "Pick one or more bots, then write the first message.", "Cancel", [Some(bots), empty].into_iter().flatten())
}
