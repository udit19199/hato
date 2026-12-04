use rune::{El, ScrollSpec, col, row, text};
use rune_kit::{ButtonVariant, Switch};

use super::App;
use super::theme::{STACK_GAP, Theme};
use crate::protocol::Routine;

fn item(routine: &Routine, t: &Theme) -> El {
    let (toggle, run) = (routine.id.clone(), routine.id.clone());
    let about = col()
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(2.0)
        .child(text(routine.id.clone()).font(t.title).color(t.text))
        .child(text(routine.description.clone()).font(t.small).color(t.muted).wrap().w_full());
    let switch = Switch::new(routine.enabled).label(format!("Run {} on its schedule", routine.id)).hide_label().on_toggle(move |s: &mut App| s.toggle_routine(&toggle));
    t.framed(row())
        .key(format!("routine/{}", routine.id))
        .role("group")
        .label(routine.id.clone())
        .gap(12.0)
        .center_y()
        .child(about)
        .child(t.button("Run now", ButtonVariant::Ghost, format!("routine/{}/run", routine.id), move |s, _| s.run_routine(&run)))
        .child(switch.build(&t.k).key(format!("routine/{}/on", routine.id)))
}

pub fn view(s: &App, t: &Theme) -> El {
    let routines = &s.model.routines;
    let body = if routines.is_empty() {
        t.empty_note("routines/empty", "No routines yet", "Routines are Markdown files in the workspace's .agents/hato/routines folder.")
    } else {
        col().key("routines/list").w_full().gap(STACK_GAP).children(routines.iter().map(|r| item(r, t)))
    };
    t.page("routines", "region", "Routines", "Prompts the bots run on a schedule. Switch one off to pause it.", "Back", [body]).scroll(ScrollSpec::default())
}
