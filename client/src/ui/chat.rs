use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::Spinner;

use super::App;
use super::theme::{READING_WIDTH, Theme};
use crate::model::Run;
use crate::protocol::{Author, Message, MessageKind, Thread};

fn header(thread: &Thread, t: &Theme) -> El {
    row()
        .key("chat-header")
        .role("heading")
        .label(thread.title.clone())
        .w_full()
        .h(52.0)
        .px(24.0)
        .center_y()
        .gap(10.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], t.line)
        .child(text(thread.title.clone()).font(t.title).color(t.text).truncate().shrink().a11y_hidden())
        .child(text(thread.members.join(", ")).font(t.meta).color(t.faint).truncate().shrink().a11y_hidden())
}

fn reply(name: &str, body: El, t: &Theme) -> El {
    col().w_full().gap(6.0).child(text(name.to_string()).font(t.name).color(t.muted)).child(body)
}

fn prose(value: &str, t: &Theme) -> El {
    text(value.to_string()).font(t.body).color(t.text).wrap().w_full().selectable(true)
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
        Author::Bot { bot_id } => reply(bot_id, prose(&m.text, t), t).key(key).role("article").label(format!("{bot_id}: {}", m.text)),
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
        body = body.child(prose(&run.text, t));
    }
    reply(&run.bot, body.child(working), t).key(format!("run/{}/{}", run.bot, run.run)).role("article").label(format!("{} reply in progress", run.bot))
}

pub fn view(s: &App, thread: &Thread, t: &Theme) -> El {
    let messages = s.model.messages(&thread.id);
    let runs: Vec<&Run> = s.model.runs_in(&thread.id).collect();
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
        .children(messages.iter().map(|m| message(m, t)))
        .children(runs.iter().map(|r| running(r, t)));
    if messages.is_empty() && runs.is_empty() {
        items = items.child(text("No messages yet.").font(t.meta).color(t.faint).self_center());
    }
    col()
        .key("chat")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(header(thread, t))
        .child(
            col()
                .key("messages")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec { stick_bottom: true })
                .scroll_edge_fade(16.0)
                .child(items),
        )
}
