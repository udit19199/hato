use rune::{El, ScrollSpec, Tx, col, row, text};
use rune_kit::{ButtonVariant, Switch};

use super::chat::button;
use super::theme::{GUTTER, READING_WIDTH, STACK_GAP, Theme};
use super::{App, empty_note, page_header};
use crate::protocol::Routine;

fn item(routine: &Routine, t: &Theme) -> El {
    let (toggle, run) = (routine.id.clone(), routine.id.clone());
    row()
        .key(format!("routine/{}", routine.id))
        .role("group")
        .label(routine.id.clone())
        .w_full()
        .px(14.0)
        .py(12.0)
        .gap(12.0)
        .center_y()
        .radius(t.k.radius.lg)
        .border(1.0, t.edge)
        .child(
            col()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(text(routine.id.clone()).font(t.title).color(t.text))
                .child(text(routine.description.clone()).font(t.small).color(t.muted).wrap().w_full()),
        )
        .child(
            button("Run now", ButtonVariant::Ghost)
                .on_press(move |s: &mut App| s.run_routine(&run))
                .build(&t.k)
                .key(format!("routine/{}/run", routine.id)),
        )
        .child(
            Switch::new(routine.enabled)
                .label(format!("Run {} on its schedule", routine.id))
                .hide_label()
                .on_toggle(move |s: &mut App| s.toggle_routine(&toggle))
                .build(&t.k)
                .key(format!("routine/{}/on", routine.id)),
        )
}

pub fn view(s: &App, t: &Theme) -> El {
    let routines = &s.model.routines;
    let empty = routines.is_empty().then(|| empty_note("routines/empty", "No routines yet", "Routines are Markdown files in the workspace's .agents/hato/routines folder.", t));
    col()
        .key("routines")
        .role("region")
        .label("Routines")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .on_escape(|s: &mut App, _: &mut Tx| s.close_routines())
        .child(
            col()
                .w_full()
                .max_w(READING_WIDTH)
                .self_center()
                .px(GUTTER)
                .pt(40.0)
                .pb(GUTTER)
                .gap(20.0)
                .child(page_header(
                    "Routines",
                    "Prompts the bots run on a schedule. Switch one off to pause it.",
                    button("Back", ButtonVariant::Ghost).on_press(|s: &mut App| s.close_routines()).build(&t.k).key("routines/back"),
                    t,
                ))
                .children((!routines.is_empty()).then(|| col().key("routines/list").w_full().gap(STACK_GAP).children(routines.iter().map(|r| item(r, t)))))
                .children(empty),
        )
}
