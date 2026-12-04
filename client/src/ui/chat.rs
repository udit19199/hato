use rune::{El, ScrollSpec, Tx, col, el, row, text};
use rune_kit::{Button, ButtonVariant, Checkbox, ControlSize, Markdown, MarkdownStyle, SegmentedControl, Spinner};

use super::theme::{READING_WIDTH, Theme};
use super::{App, Strip, ask};
use crate::model::{Run, RunError};
use crate::protocol::{Author, Message, MessageKind, Mode, Thread};

const MODES: [(Mode, &str); 3] = [(Mode::Supervised, "Supervised"), (Mode::Auto, "Auto"), (Mode::Full, "Full access")];

fn small(label: &str, variant: ButtonVariant) -> Button {
    Button::new(label).variant(variant).control_size(ControlSize::Small)
}

fn mode_control(thread: &Thread, t: &Theme) -> El {
    let labels: Vec<&str> = MODES.iter().map(|(_, l)| *l).collect();
    let at = MODES.iter().position(|(m, _)| *m == thread.mode);
    SegmentedControl::new(&labels, at)
        .label("Access")
        .fit()
        .on_pick(|s: &mut App, i: usize, _: &mut Tx| s.set_mode(MODES[i].0))
        .build(&t.k)
        .key("mode")
}

fn header(s: &App, thread: &Thread, t: &Theme) -> El {
    let members = small("Members", ButtonVariant::Ghost)
        .expanded(s.strip == Strip::Members)
        .on_press_tx(|s: &mut App, tx: &mut Tx| s.show_strip(Strip::Members, tx))
        .build(&t.k)
        .key("members");
    let delete = small("Delete", ButtonVariant::Ghost)
        .expanded(s.strip == Strip::ConfirmDelete)
        .on_press_tx(|s: &mut App, tx: &mut Tx| s.show_strip(Strip::ConfirmDelete, tx))
        .build(&t.k)
        .key("delete");
    row()
        .key("chat-header")
        .w_full()
        .h(52.0)
        .px(24.0)
        .center_y()
        .gap(10.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], t.line)
        .child(
            row()
                .role("heading")
                .label(thread.title.clone())
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .center_y()
                .gap(10.0)
                .child(text(thread.title.clone()).font(t.title).color(t.text).truncate().shrink().a11y_hidden())
                .child(text(thread.members.join(", ")).font(t.meta).color(t.faint).truncate().shrink().a11y_hidden()),
        )
        .child(mode_control(thread, t))
        .child(members)
        .child(delete)
}

fn strip(key: &str, label: &str, t: &Theme) -> El {
    row()
        .key(key.to_string())
        .role("group")
        .label(label.to_string())
        .w_full()
        .min_h(48.0)
        .px(24.0)
        .py(8.0)
        .center_y()
        .gap(10.0)
        .fill(t.k.c.layer_01)
        .border_sides([0.0, 0.0, 1.0, 0.0], t.line)
        .on_escape(|s: &mut App, _: &mut Tx| s.strip = Strip::Closed)
}

fn confirm_delete(t: &Theme) -> El {
    strip("confirm-delete", "Delete this chat", t)
        .child(text("Delete this chat and all its messages? This cannot be undone.").font(t.meta).color(t.text).grow(1.0).shrink().wrap())
        .child(small("Cancel", ButtonVariant::Ghost).on_press(|s: &mut App| s.strip = Strip::Closed).build(&t.k).key("delete/cancel"))
        .child(small("Delete chat", ButtonVariant::Danger).on_press(|s: &mut App| s.delete_thread()).build(&t.k).key("delete/confirm"))
}

fn members_strip(s: &App, thread: &Thread, t: &Theme) -> El {
    let boxes = row().key("members/bots").role("group").label("Bots in this chat").focus_group().grow(1.0).shrink().gap(16.0).children(s.model.bots.iter().map(|bot| {
        let id = bot.id.clone();
        Checkbox::new(thread.members.contains(&bot.id))
            .label(bot.id.clone())
            .on_toggle(move |s: &mut App| s.toggle_member(&id))
            .build(&t.k)
            .key(format!("member/{}", bot.id))
    }));
    strip("members-strip", "Members", t)
        .child(text("Bots").font(t.name).color(t.muted))
        .child(boxes)
        .child(small("Done", ButtonVariant::Ghost).on_press(|s: &mut App| s.strip = Strip::Closed).build(&t.k).key("members/done"))
}

fn reply(name: &str, body: El, t: &Theme) -> El {
    col().w_full().gap(6.0).child(text(name.to_string()).font(t.name).color(t.muted)).child(body)
}

fn markdown(value: &str, streaming: bool, t: &Theme) -> El {
    let style = MarkdownStyle::from_kit(&t.k).body_font(t.body).text(t.text);
    Markdown::new(value)
        .style(style)
        .streaming(streaming)
        .selectable(true)
        .on_link_tx(|_: &mut App, url: &str, tx: &mut Tx| {
            let _ = tx.open_url(url);
        })
        .build(&t.k)
        .key("md")
        .w_full()
}

fn message(m: &Message, t: &Theme) -> El {
    let key = format!("message/{}", m.seq);
    if m.kind == MessageKind::EpisodeBreak {
        return el().key(key).role("separator").label("New episode").w_full().h(1.0).my(8.0).fill(t.line);
    }
    match &m.author {
        Author::User => row().key(key).w_full().justify_end().child(
            text(m.text.clone())
                .role("text")
                .label(format!("You: {}", m.text))
                .font(t.body)
                .color(t.text)
                .wrap()
                .max_w(READING_WIDTH * 0.75)
                .px(14.0)
                .py(9.0)
                .radius(18.0)
                .fill(t.bubble)
                .selectable(true),
        ),
        Author::Bot { bot_id } => reply(bot_id, markdown(&m.text, false, t), t).key(key).role("article").label(format!("{bot_id}: {}", m.text)),
        Author::System => row()
            .key(key)
            .w_full()
            .center()
            .child(text(m.text.clone()).font(t.meta).color(t.k.c.danger.fg).wrap().max_w(READING_WIDTH * 0.8)),
    }
}

fn tool_line(name: &str, ms: f64, is_error: bool, t: &Theme) -> El {
    let ink = if is_error { t.k.c.danger.fg } else { t.faint };
    text(format!("{name} · {} ms", ms.round() as u64)).font(t.k.ty.mono).color(ink)
}

fn running(run: &Run, t: &Theme) -> El {
    let working = row()
        .key("working")
        .role("status")
        .label(format!("{} is working", run.bot))
        .gap(6.0)
        .center_y()
        .child(Spinner::new().size(12.0).color(t.faint).build(&t.k))
        .child(text("working").font(t.meta).color(t.faint).a11y_hidden());
    let mut body = col().w_full().gap(8.0);
    if !run.tools.is_empty() {
        body = body.child(col().key("tools").gap(2.0).children(run.tools.iter().map(|u| tool_line(&u.name, u.ms, u.is_error, t))));
    }
    if !run.text.is_empty() {
        body = body.child(markdown(&run.text, true, t));
    }
    reply(&run.bot, body.child(working), t).key(format!("run/{}/{}", run.bot, run.run)).role("article").label(format!("{} reply in progress", run.bot))
}

fn failed(error: &RunError, t: &Theme) -> El {
    let body = col()
        .w_full()
        .gap(8.0)
        .child(text(error.text.clone()).role("alert").font(t.meta).color(t.k.c.danger.fg).wrap().w_full().selectable(true))
        .child(row().child(small("Retry", ButtonVariant::Neutral).on_press_tx(|s: &mut App, tx: &mut Tx| s.retry(tx)).build(&t.k).key("retry")));
    reply(&error.bot, body, t).key(format!("error/{}", error.bot)).role("article").label(format!("{} failed: {}", error.bot, error.text))
}

fn older(t: &Theme) -> El {
    row()
        .key("older")
        .role("status")
        .label("Loading earlier messages")
        .w_full()
        .center()
        .gap(6.0)
        .no_scroll_anchor()
        .on_visible(|s: &mut App, on: bool, _: &mut Tx| {
            if on {
                s.load_older();
            }
        })
        .child(Spinner::new().size(12.0).color(t.faint).build(&t.k))
        .child(text("Loading earlier messages").font(t.meta).color(t.faint).a11y_hidden())
}

pub fn view(s: &App, thread: &Thread, t: &Theme) -> El {
    let messages = s.model.messages(&thread.id);
    let runs: Vec<&Run> = s.model.runs_in(&thread.id).collect();
    let errors: Vec<&RunError> = s.model.errors_in(&thread.id).collect();
    let asks: Vec<El> = s.model.asks_in(&thread.id).map(|a| ask::card(s, a, t)).collect();
    let quiet = messages.is_empty() && runs.is_empty() && errors.is_empty() && asks.is_empty();
    let mut items = col()
        .key("transcript")
        .role("log")
        .label("Messages")
        .w_full()
        .max_w(READING_WIDTH)
        .self_center()
        .px(24.0)
        .py(24.0)
        .gap(22.0)
        .children(s.model.has_older(&thread.id).then(|| older(t)))
        .children(messages.iter().map(|m| message(m, t)))
        .children(errors.iter().map(|e| failed(e, t)))
        .children(runs.iter().map(|r| running(r, t)))
        .children(asks);
    if quiet {
        items = items.child(text("No messages yet.").font(t.meta).color(t.faint).self_center());
    }
    let strip = match s.strip {
        Strip::Closed => None,
        Strip::ConfirmDelete => Some(confirm_delete(t)),
        Strip::Members => Some(members_strip(s, thread, t)),
    };
    col()
        .key("chat")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(header(s, thread, t))
        .children(strip)
        .child(
            col()
                .key("messages")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec { stick_bottom: true })
                .scroll_anchor()
                .scroll_edge_fade(16.0)
                .child(items),
        )
}
