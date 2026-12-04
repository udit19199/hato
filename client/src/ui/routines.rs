use rune::{El, ScrollSpec, Tx, col, row, text};
use rune_kit::{Button, ButtonVariant, ControlSize, Switch};

use super::App;
use super::theme::{READING_WIDTH, Theme};
use crate::protocol::Routine;

fn item(routine: &Routine, t: &Theme) -> El {
    let (toggle, run) = (routine.id.clone(), routine.id.clone());
    row()
        .key(format!("routine/{}", routine.id))
        .role("group")
        .label(routine.id.clone())
        .w_full()
        .px(12.0)
        .py(10.0)
        .gap(12.0)
        .center_y()
        .radius(t.k.radius.md)
        .border(1.0, t.line)
        .child(
            col()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(text(routine.id.clone()).font(t.title).color(t.text))
                .child(text(routine.description.clone()).font(t.meta).color(t.muted).wrap().w_full()),
        )
        .child(
            Button::new("Run now")
                .variant(ButtonVariant::Ghost)
                .control_size(ControlSize::Small)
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
    let empty = routines.is_empty().then(|| {
        text("Routines are Markdown files in the workspace's .agents/hato/routines folder.").key("routines/empty").font(t.meta).color(t.faint).wrap().w_full()
    });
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
                .px(24.0)
                .pt(40.0)
                .pb(24.0)
                .gap(20.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(12.0)
                        .child(
                            col()
                                .grow(1.0)
                                .gap(4.0)
                                .child(text("Routines").font(t.heading).color(t.text))
                                .child(text("Prompts the bots run on a schedule. Switch one off to pause it.").font(t.meta).color(t.muted)),
                        )
                        .child(
                            Button::new("Back")
                                .variant(ButtonVariant::Ghost)
                                .on_press(|s: &mut App| s.close_routines())
                                .build(&t.k)
                                .key("routines/back"),
                        ),
                )
                .children((!routines.is_empty()).then(|| col().key("routines/list").w_full().gap(4.0).children(routines.iter().map(|r| item(r, t)))))
                .children(empty),
        )
}
