pub mod chat;
pub mod composer;
pub mod ask;
pub mod new_chat;
pub mod routines;
pub mod settings;
pub mod sidebar;
pub mod theme;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use rune::{AppSpec, Color, Cx, El, FileDialogOptions, KeyEvent, TextEdit, Tx, col, el, row, text};
use rune_kit::{ButtonVariant, ComboboxState, Spinner};
use serde::de::DeserializeOwned;

use crate::conn::{Conn, Feed};
use crate::launch::{Launch, STARTING};
use crate::model::Model;
use crate::protocol::{Command, Created, Decision, Event, Message, Mode, SettingKey, Settings, Thread};
use theme::{CARD_PADDING, GUTTER, STACK_GAP, Theme};

#[derive(Clone, Debug, PartialEq)]
pub enum Link {
    Connecting,
    Starting,
    Up,
    Down(String),
    Failed(String),
}

pub type Update = Box<dyn FnOnce(&mut App, &mut Tx) + Send>;
pub type Post = Arc<dyn Fn(Update) + Send + Sync>;

#[derive(Clone)]
pub struct Client {
    conn: Arc<Conn>,
    launch: Arc<Launch>,
    watching: Arc<AtomicBool>,
    post: Post,
}

impl Client {
    pub fn new(conn: Arc<Conn>, launch: Launch, post: Post) -> Client {
        Client { conn, launch: Arc::new(launch), watching: Arc::default(), post }
    }

    fn update(&self, f: impl FnOnce(&mut App, &mut Tx) + Send + 'static) {
        (self.post)(Box::new(f));
    }

    pub fn start(&self) {
        let client = self.clone();
        std::thread::spawn(move || {
            let (starting, exited) = (client.clone(), client.clone());
            let launched = client.launch.run(
                move || starting.update(|s, _| s.link = Link::Starting),
                move |line| exited.update(move |s, _| s.link = Link::Failed(line)),
            );
            match launched {
                Err(line) => client.update(move |s, _| s.link = Link::Failed(line)),
                Ok(()) if !client.watching.swap(true, Ordering::Relaxed) => {
                    let feeder = client.clone();
                    client.conn.clone().watch(move |feed| feeder.update(move |s, tx| s.feed(feed, tx)));
                }
                Ok(()) => {}
            }
        });
    }

    fn call<T: DeserializeOwned + Send + 'static>(&self, command: Command, done: impl FnOnce(&mut App, Result<T, String>, &mut Tx) + Send + 'static) {
        let client = self.clone();
        std::thread::spawn(move || {
            let result = client.conn.request::<T>(command);
            client.update(move |s, tx| done(s, result, tx));
        });
    }
}

pub fn spec() -> AppSpec<App> {
    AppSpec { min_size: Some((640.0, 420.0)), on_key: Some(on_key), ..AppSpec::new("Hato", (1100.0, 720.0), || App::new(None), view) }
}

fn settled(s: &mut App, result: Result<(), String>, _: &mut Tx) {
    s.reply(result);
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Strip {
    Closed,
    ConfirmDelete,
    Members,
}

pub struct App {
    pub model: Model,
    pub link: Link,
    pub selected: Option<String>,
    pub picking: Option<Vec<String>>,
    pub routines: bool,
    pub settings: bool,
    pub workspace: TextEdit,
    pub memory: TextEdit,
    pub setting_error: Option<(SettingKey, String)>,
    pub model_picker: ComboboxState,
    pub strip: Strip,
    pub denying: Option<String>,
    pub deny_note: TextEdit,
    pub loading_older: bool,
    pub sending: bool,
    pub draft: TextEdit,
    pub notice: Option<String>,
    pub client: Option<Client>,
}

impl App {
    pub fn new(client: Option<Client>) -> App {
        App {
            model: Model::default(),
            link: Link::Connecting,
            selected: None,
            picking: None,
            routines: false,
            settings: false,
            workspace: TextEdit::new(""),
            memory: TextEdit::new(""),
            setting_error: None,
            model_picker: ComboboxState::default(),
            strip: Strip::Closed,
            denying: None,
            deny_note: TextEdit::new(""),
            loading_older: false,
            sending: false,
            draft: TextEdit::new(""),
            notice: None,
            client,
        }
    }

    pub fn reply<T>(&mut self, result: Result<T, String>) -> Option<T> {
        match result {
            Ok(value) => {
                self.notice = None;
                Some(value)
            }
            Err(error) => {
                self.notice = Some(error);
                None
            }
        }
    }

    pub fn feed(&mut self, feed: Feed, tx: &mut Tx) {
        match feed {
            Feed::Up(snapshot) => {
                self.model.load(snapshot);
                self.link = Link::Up;
                self.notice = None;
                self.selected = self.selected.take().filter(|id| self.model.thread(id).is_some());
                match self.selected.clone() {
                    Some(id) => self.fetch_history(id, false),
                    None if self.picking.is_none() && !self.routines && !self.settings => {
                        if let Some(first) = self.model.threads_by_activity().first().map(|t| t.id.clone()) {
                            self.select(first, tx);
                        }
                    }
                    None => {}
                }
            }
            Feed::Event(event) => {
                if let Event::Ask { thread_id, id, .. } = &event
                    && self.selected.as_ref() == Some(thread_id)
                    && !self.model.asks.iter().any(|a| &a.id == id)
                {
                    tx.focus_when_shown(format!("ask/{id}/allow"), true);
                }
                if let Event::Settings { settings } = &event {
                    self.sync_fields(settings);
                }
                let gone = matches!(&event, Event::Thread { thread_id, thread: None } if self.selected.as_ref() == Some(thread_id));
                self.model.apply(event);
                if gone {
                    self.selected = None;
                    self.strip = Strip::Closed;
                }
            }
            Feed::Down(reason) => {
                self.model.lost();
                if !matches!(self.link, Link::Failed(_)) {
                    self.link = Link::Down(reason);
                }
            }
        }
    }

    fn fetch_history(&self, id: String, scroll: bool) {
        if let Some(client) = &self.client {
            let command = Command::History { thread_id: id.clone(), before_seq: None, limit: None };
            client.call(command, move |s: &mut App, result: Result<Vec<Message>, String>, tx: &mut Tx| {
                if let Some(page) = s.reply(result) {
                    s.model.history(&id, page);
                    if scroll {
                        tx.scroll_to_bottom("messages");
                    }
                }
            });
        }
    }

    pub fn relaunch(&mut self) {
        self.link = Link::Connecting;
        if let Some(client) = &self.client {
            client.start();
        }
    }

    pub fn select(&mut self, id: String, tx: &mut Tx) {
        self.picking = None;
        self.routines = false;
        self.settings = false;
        self.strip = Strip::Closed;
        self.denying = None;
        self.loading_older = false;
        self.selected = Some(id.clone());
        self.fetch_history(id, true);
        tx.scroll_to_bottom("messages");
    }

    pub fn new_chat(&mut self, tx: &mut Tx) {
        self.routines = false;
        self.settings = false;
        self.picking = Some(Vec::new());
        tx.focus_when_shown("new-chat/bots", true);
    }

    pub fn close_new_chat(&mut self) {
        self.picking = None;
    }

    pub fn toggle_bot(&mut self, bot: &str) {
        if let Some(picked) = &mut self.picking {
            match picked.iter().position(|b| b == bot) {
                Some(at) => {
                    picked.remove(at);
                }
                None => picked.push(bot.to_string()),
            }
        }
    }

    pub fn open_routines(&mut self, tx: &mut Tx) {
        self.picking = None;
        self.settings = false;
        self.routines = true;
        tx.focus("routines/back", true);
    }

    pub fn close_routines(&mut self) {
        self.routines = false;
    }

    pub fn open_settings(&mut self, tx: &mut Tx) {
        self.picking = None;
        self.routines = false;
        self.settings = true;
        self.setting_error = None;
        let current = self.model.settings.clone().unwrap_or_default();
        self.workspace = TextEdit::new(current.workspace);
        self.memory = TextEdit::new(current.memory);
        tx.focus("settings/workspace", true);
    }

    pub fn close_settings(&mut self) {
        self.settings = false;
        self.model_picker.close();
    }

    fn sync_fields(&mut self, next: &Settings) {
        let current = self.model.settings.clone().unwrap_or_default();
        if self.workspace.text == current.workspace {
            self.workspace = TextEdit::new(next.workspace.as_str());
        }
        if self.memory.text == current.memory {
            self.memory = TextEdit::new(next.memory.as_str());
        }
    }

    pub fn save_setting(&mut self, key: SettingKey) {
        let value = match key {
            SettingKey::Workspace => self.workspace.text.trim().to_string(),
            SettingKey::Memory => self.memory.text.trim().to_string(),
            SettingKey::Model => return,
        };
        self.set(key, value);
    }

    pub fn choose_model(&mut self, id: &str, tx: &mut Tx) {
        if !self.settings && self.model.needs_model() {
            tx.focus("new-chat", true);
        }
        self.set(SettingKey::Model, id.to_string());
    }

    pub fn choose_workspace(&mut self, tx: &mut Tx) {
        let directory = Some(PathBuf::from(self.workspace.text.trim())).filter(|p| p.is_dir());
        let options = FileDialogOptions { title: "Choose the workspace folder".into(), directory, ..FileDialogOptions::default() };
        tx.open_folder(options, |s: &mut App, result, _: &mut Tx| match result {
            Ok(Some(path)) => {
                s.workspace = TextEdit::new(path.to_string_lossy());
                s.save_setting(SettingKey::Workspace);
            }
            Ok(None) => {}
            Err(error) => s.setting_error = Some((SettingKey::Workspace, error.to_string())),
        });
    }

    fn set(&mut self, key: SettingKey, value: String) {
        if let Some(client) = &self.client {
            let sent = value.clone();
            client.call(Command::Set { key, value }, move |s: &mut App, result, _: &mut Tx| s.setting_saved(key, &sent, result));
        }
    }

    pub fn setting_saved(&mut self, key: SettingKey, sent: &str, result: Result<Settings, String>) {
        match result {
            Ok(settings) => {
                self.setting_error = None;
                self.sync_fields(&settings);
                match key {
                    SettingKey::Workspace if self.workspace.text.trim() == sent => self.workspace = TextEdit::new(settings.workspace.as_str()),
                    SettingKey::Memory if self.memory.text.trim() == sent => self.memory = TextEdit::new(settings.memory.as_str()),
                    SettingKey::Workspace | SettingKey::Memory | SettingKey::Model => {}
                }
                self.model.settings = Some(settings);
            }
            Err(error) => self.setting_error = Some((key, error)),
        }
    }

    pub fn setting_error(&self, key: SettingKey) -> Option<&str> {
        self.setting_error.as_ref().filter(|(k, _)| *k == key).map(|(_, e)| e.as_str())
    }

    pub fn toggle_routine(&mut self, routine_id: &str) {
        let Some(enabled) = self.model.routines.iter().find(|r| r.id == routine_id).map(|r| !r.enabled) else { return };
        let id = routine_id.to_string();
        if let Some(client) = &self.client {
            client.call(Command::Routine { routine_id: id.clone(), enabled }, move |s: &mut App, result: Result<(), String>, _: &mut Tx| {
                if s.reply(result).is_some() {
                    s.model.set_routine(&id, enabled);
                }
            });
        }
    }

    pub fn run_routine(&mut self, routine_id: &str) {
        if let Some(client) = &self.client {
            client.call(Command::RoutineRun { routine_id: routine_id.to_string() }, settled);
        }
    }

    fn update_thread(&self, command: Command) {
        if let Some(client) = &self.client {
            client.call(command, |s: &mut App, result: Result<Thread, String>, _: &mut Tx| {
                if let Some(thread) = s.reply(result) {
                    s.model.upsert_thread(thread);
                }
            });
        }
    }

    pub fn set_mode(&mut self, mode: Mode) {
        if let Some(thread_id) = self.selected.clone() {
            self.update_thread(Command::Mode { thread_id, mode });
        }
    }

    pub fn show_strip(&mut self, strip: Strip, tx: &mut Tx) {
        self.strip = if self.strip == strip { Strip::Closed } else { strip };
        match self.strip {
            Strip::Closed => {}
            Strip::ConfirmDelete => tx.focus("confirm-delete", true),
            Strip::Members => tx.focus("members-strip", true),
        }
    }

    pub fn toggle_member(&mut self, bot: &str) {
        let Some(thread) = self.selected.as_deref().and_then(|id| self.model.thread(id)) else { return };
        let (thread_id, member) = (thread.id.clone(), thread.members.iter().any(|m| m == bot));
        let names = Some(vec![bot.to_string()]);
        let (add, remove) = if member { (None, names) } else { (names, None) };
        self.update_thread(Command::Members { thread_id, add, remove });
    }

    pub fn delete_thread(&mut self) {
        self.strip = Strip::Closed;
        let Some(thread_id) = self.selected.take() else { return };
        self.model.remove_thread(&thread_id);
        if let Some(client) = &self.client {
            client.call(Command::Delete { thread_id }, settled);
        }
    }

    pub fn answer(&mut self, ask_id: &str, decision: Decision) {
        let note = Some(self.deny_note.text.trim().to_string()).filter(|n| decision == Decision::Deny && !n.is_empty());
        self.denying = None;
        self.deny_note.clear();
        self.model.answered(ask_id);
        if let Some(client) = &self.client {
            client.call(Command::Answer { ask_id: ask_id.to_string(), decision, note }, settled);
        }
    }

    pub fn open_deny(&mut self, ask_id: &str, tx: &mut Tx) {
        self.denying = Some(ask_id.to_string());
        self.deny_note.clear();
        tx.focus(format!("ask/{ask_id}/note"), true);
    }

    pub fn close_deny(&mut self) {
        self.denying = None;
    }

    pub fn retry(&mut self, tx: &mut Tx) {
        let Some(thread_id) = self.selected.clone() else { return };
        let Some(text) = self.model.last_user_text(&thread_id).map(str::to_string) else { return };
        self.model.errors.retain(|e| e.thread_id != thread_id);
        if let Some(client) = &self.client {
            client.call(Command::Send { thread_id, text }, |s: &mut App, result: Result<Message, String>, _: &mut Tx| {
                if let Some(message) = s.reply(result) {
                    s.model.receive(message);
                }
            });
        }
        tx.scroll_to_bottom("messages");
    }

    pub fn load_older(&mut self) {
        let Some(thread_id) = self.selected.clone() else { return };
        let Some(first) = self.model.messages(&thread_id).first().map(|m| m.seq) else { return };
        if self.loading_older || first <= 1 {
            return;
        }
        let Some(client) = self.client.clone() else { return };
        self.loading_older = true;
        let command = Command::History { thread_id: thread_id.clone(), before_seq: Some(first), limit: None };
        client.call(command, move |s: &mut App, result: Result<Vec<Message>, String>, tx: &mut Tx| {
            s.loading_older = false;
            if let Some(page) = s.reply(result) {
                s.model.older(&thread_id, page);
                tx.keep_on_screen(format!("message/{first}"));
            }
        });
    }

    pub fn running(&self) -> bool {
        self.picking.is_none() && self.selected.as_deref().is_some_and(|id| self.model.is_running(id))
    }

    pub fn can_send(&self) -> bool {
        let has_text = !self.sending && !self.draft.text.trim().is_empty();
        match (&self.picking, &self.selected) {
            (Some(picked), _) => has_text && !picked.is_empty(),
            (None, Some(_)) => has_text,
            (None, None) => false,
        }
    }

    pub fn send(&mut self, tx: &mut Tx) {
        if !self.can_send() {
            return;
        }
        let text = self.draft.text.trim().to_string();
        let Some(client) = self.client.clone() else { return };
        match (self.picking.clone(), self.selected.clone()) {
            (Some(bots), _) => client.call(Command::Create { bots, title: None, text }, |s: &mut App, result, tx: &mut Tx| s.created(result, tx)),
            (None, Some(thread_id)) => client.call(Command::Send { thread_id, text }, |s: &mut App, result, _: &mut Tx| s.sent(result)),
            (None, None) => return,
        }
        self.sending = true;
        tx.scroll_to_bottom("messages");
    }

    pub fn sent(&mut self, result: Result<Message, String>) {
        self.sending = false;
        if let Some(message) = self.reply(result) {
            self.draft.clear();
            self.model.receive(message);
        }
    }

    pub fn created(&mut self, result: Result<Created, String>, tx: &mut Tx) {
        self.sending = false;
        if let Some(created) = self.reply(result) {
            self.draft.clear();
            let id = created.thread.id.clone();
            self.model.upsert_thread(created.thread);
            self.model.receive(created.message);
            self.select(id, tx);
        }
    }

    pub fn stop(&mut self) {
        if let (Some(client), Some(thread_id)) = (&self.client, self.selected.clone()) {
            client.call(Command::Stop { thread_id }, settled);
        }
    }
}

pub fn on_key(s: &mut App, key: &KeyEvent, tx: &mut Tx) -> bool {
    if key.is_command('n') {
        s.new_chat(tx);
        return true;
    }
    if key.is_command('r') {
        s.open_routines(tx);
        return true;
    }
    if key.is_command(',') {
        s.open_settings(tx);
        return true;
    }
    false
}

fn banner(link: &Link, t: &Theme) -> Option<El> {
    let (reason, retry) = match link {
        Link::Connecting | Link::Up => return None,
        Link::Starting => (STARTING, false),
        Link::Down(reason) => (reason.as_str(), false),
        Link::Failed(reason) => (reason.as_str(), true),
    };
    let mark = if *link == Link::Starting {
        Spinner::new().size(12.0).color(t.muted).build(&t.k).a11y_hidden()
    } else {
        el().size(6.0, 6.0).radius(3.0).fill(t.k.c.warning.icon).a11y_hidden()
    };
    let line = row()
        .shrink()
        .min_w(0.0)
        .center_y()
        .gap(8.0)
        .child(mark)
        .child(text(reason.to_string()).font(t.small).color(t.muted).wrap().shrink().a11y_hidden());
    let retry = retry.then(|| chat::button("Retry", ButtonVariant::Ghost).on_press(|s: &mut App| s.relaunch()).build(&t.k).key("banner/retry"));
    Some(
        row()
            .key("banner")
            .role("status")
            .label(reason.to_string())
            .w_full()
            .min_h(36.0)
            .px(GUTTER)
            .py(4.0)
            .center()
            .gap(12.0)
            .border_sides([0.0, 0.0, 1.0, 0.0], t.line)
            .child(line)
            .children(retry),
    )
}

fn placeholder(t: &Theme, line: &str, action: Option<El>) -> El {
    col()
        .key("placeholder")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .center()
        .gap(16.0)
        .child(text(line.to_string()).font(t.body).color(t.muted))
        .children(action)
}

pub fn page_header(title: &str, line: &str, action: El, t: &Theme) -> El {
    col()
        .w_full()
        .gap(4.0)
        .child(row().w_full().center_y().gap(12.0).child(text(title.to_string()).font(t.heading).color(t.text).grow(1.0).shrink()).child(action))
        .child(text(line.to_string()).font(t.small).color(t.muted).wrap().w_full())
}

pub fn empty_note(key: &str, title: &str, line: &str, t: &Theme) -> El {
    col()
        .key(key.to_string())
        .w_full()
        .padding(20.0)
        .gap(4.0)
        .radius(t.k.radius.lg)
        .border(1.0, t.line)
        .child(text(title.to_string()).font(t.title).color(t.text))
        .child(text(line.to_string()).font(t.small).color(t.muted).wrap().w_full())
}

pub fn framed(e: El, t: &Theme) -> El {
    e.w_full().px(14.0).py(12.0).radius(t.k.radius.lg).border(1.0, t.edge)
}

pub fn quiet_error(key: &str, error: &str, t: &Theme) -> El {
    text(error.to_string()).key(key.to_string()).role("alert").font(t.small).color(t.k.c.danger.fg).wrap().w_full()
}

pub fn panel(t: &Theme, edge: Color) -> El {
    col().w_full().padding(CARD_PADDING).gap(10.0).radius(t.k.radius.lg).fill(t.card).border(1.0, edge)
}

pub fn card_head(bot: &str, doing: String, t: &Theme) -> El {
    row().gap(6.0).child(text(bot.to_string()).font(t.name).color(t.muted)).child(text(doing).font(t.name).color(t.text))
}

pub fn actions(buttons: impl IntoIterator<Item = El>) -> El {
    row().gap(STACK_GAP).center_y().children(buttons)
}

fn main_pane(s: &App, t: &Theme, layer: &mut Vec<El>) -> El {
    if let Some(picked) = &s.picking {
        return col().w_full().grow(1.0).min_h(0.0).child(new_chat::view(s, picked, t)).child(composer::view(s, t));
    }
    if s.routines {
        return routines::view(s, t);
    }
    if s.settings {
        return settings::view(s, t, layer);
    }
    if let Some(thread) = s.selected.as_deref().and_then(|id| s.model.thread(id)) {
        return col().w_full().grow(1.0).min_h(0.0).child(chat::view(s, thread, t)).child(composer::view(s, t));
    }
    match s.link {
        Link::Connecting => return placeholder(t, "Connecting to the core…", None),
        Link::Starting | Link::Failed(_) => return col().key("placeholder").w_full().grow(1.0),
        Link::Up | Link::Down(_) => {}
    }
    if s.model.needs_model() {
        return settings::setup(s, t, layer);
    }
    if s.model.threads.is_empty() {
        return placeholder(t, "No chats yet. Start one with a bot.", Some(sidebar::new_chat_button(t, "new-chat-empty")));
    }
    placeholder(t, "Pick a chat, or start a new one.", None)
}

pub fn view(s: &App, cx: &mut Cx<App>) -> El {
    let t = theme::theme(cx.system_dark());
    let mut layer = Vec::new();
    let main = col()
        .key("main")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h_full()
        .min_h(0.0)
        .fill(t.page)
        .children(banner(&s.link, &t))
        .child(main_pane(s, &t, &mut layer));
    rune_kit::root(row().key("root").w_full().h_full().fill(t.page).child(sidebar::view(s, &t)).child(main), layer)
}
