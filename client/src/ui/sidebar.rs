use rune::{El, Tx, col, row, text};
use rune_kit::shell::{RowStatus, Sidebar, SidebarRow};
use rune_kit::{Button, ButtonVariant};

use super::App;
use super::theme::{SIDEBAR_WIDTH, Theme};

pub fn new_chat_button(t: &Theme, key: &str) -> El {
    Button::new("New chat")
        .variant(ButtonVariant::Neutral)
        .shortcut("⌘N")
        .on_press_tx(|s: &mut App, tx: &mut Tx| s.new_chat(tx))
        .build(&t.k)
        .key(key.to_string())
}

pub fn view(s: &App, t: &Theme) -> El {
    let threads = s.model.threads_by_activity();
    let header = row()
        .w_full()
        .h(52.0)
        .px(8.0)
        .center_y()
        .gap(8.0)
        .child(text("Chats").font(t.title).color(t.text).grow(1.0))
        .child(new_chat_button(t, "new-chat"));
    let routines = SidebarRow::new("Routines")
        .subtitle(format!("{} on", s.model.routines.iter().filter(|r| r.enabled).count()))
        .height(46.0)
        .selected(s.routines)
        .on_select(|s: &mut App, tx: &mut Tx| s.open_routines(tx))
        .build(&t.k)
        .key("routines-row");
    let mut sidebar = Sidebar::new().label("Chats").header(header).header_padding(0.0, 4.0).footer(routines);
    if threads.is_empty() {
        sidebar = sidebar.child(row().key("no-chats").w_full().px(8.0).py(6.0).child(text("No chats yet").font(t.meta).color(t.faint)));
    }
    for thread in threads {
        let id = thread.id.clone();
        let mut item = SidebarRow::new(thread.title.clone())
            .subtitle(thread.members.join(", "))
            .height(46.0)
            .selected(s.picking.is_none() && !s.routines && s.selected.as_deref() == Some(thread.id.as_str()))
            .on_select(move |s: &mut App, tx: &mut Tx| s.select(id.clone(), tx));
        if s.model.is_running(&thread.id) {
            item = item.status(RowStatus::Busy);
        }
        sidebar = sidebar.child(item.build(&t.k).key(format!("thread/{}", thread.id)));
    }
    col()
        .key("sidebar-pane")
        .w(SIDEBAR_WIDTH)
        .h_full()
        .min_h(0.0)
        .fill(t.sidebar)
        .border_sides([0.0, 1.0, 0.0, 0.0], t.line)
        .child(sidebar.build(&t.k))
}
