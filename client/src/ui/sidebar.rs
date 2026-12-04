use rune::{El, Tx, col, row, text};
use rune_kit::shell::{RowStatus, Sidebar, SidebarRow};
use rune_kit::{Button, ButtonVariant};

use super::{App, Screen};
use super::theme::{BAR_HEIGHT, SIDEBAR_WIDTH, Theme};

pub fn new_chat_button(t: &Theme, key: &str) -> El {
    Button::new("New chat")
        .variant(ButtonVariant::Neutral)
        .shortcut("⌘N")
        .on_press_tx(|s: &mut App, tx: &mut Tx| s.new_chat(tx))
        .build(&t.k)
        .key(key)
}

fn settings_line(s: &App) -> String {
    match (s.model.model_name(), s.model.needs_model()) {
        (Some(name), _) => name.to_string(),
        (None, true) => "Pick a model".into(),
        (None, false) => "Workspace and model".into(),
    }
}

fn row_look(item: SidebarRow, selected: bool, t: &Theme) -> El {
    let built = item.height(46.0).subtitle_color(t.muted).selected(selected).build(&t.k);
    if selected { built.fill(t.page).border(1.0, t.line) } else { built }
}

pub fn view(s: &App, t: &Theme) -> El {
    let threads = s.model.threads_by_activity();
    let header = row()
        .w_full()
        .h(BAR_HEIGHT)
        .px(8.0)
        .center_y()
        .gap(8.0)
        .child(text("Chats").font(t.title).color(t.text).grow(1.0))
        .child(new_chat_button(t, "new-chat"));
    let on = s.model.routines.iter().filter(|r| r.enabled).count();
    let routines = SidebarRow::new("Routines").subtitle(format!("{on} on")).on_select(|s: &mut App, tx: &mut Tx| s.open_routines(tx));
    let settings = SidebarRow::new("Settings").subtitle(settings_line(s)).on_select(|s: &mut App, tx: &mut Tx| s.open_settings(tx));
    let routines = row_look(routines, s.screen == Screen::Routines, t).key("routines-row");
    let settings = row_look(settings, s.screen == Screen::Settings, t).key("settings-row");
    let footer = col().w_full().gap(2.0).child(routines).child(settings);
    let mut sidebar = Sidebar::new().label("Chats").header(header).header_padding(0.0, 4.0).footer(footer);
    if threads.is_empty() {
        sidebar = sidebar.child(row().key("no-chats").w_full().px(8.0).py(6.0).child(text("No chats yet").font(t.small).color(t.muted)));
    }
    for thread in threads {
        let id = thread.id.clone();
        let mut item = SidebarRow::new(thread.title.clone()).subtitle(thread.members.join(", ")).on_select(move |s: &mut App, tx: &mut Tx| s.select(id.clone(), tx));
        if s.model.is_running(&thread.id) {
            item = item.status(RowStatus::Busy);
        }
        let selected = s.screen == Screen::Chat && s.selected.as_deref() == Some(thread.id.as_str());
        sidebar = sidebar.child(row_look(item, selected, t).key(format!("thread/{}", thread.id)));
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
