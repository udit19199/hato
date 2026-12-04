pub mod chat;
pub mod composer;
pub mod new_chat;
pub mod sidebar;
pub mod theme;

use std::sync::Arc;

use rune::{AppHandle, Cx, El, KeyEvent, TextEdit, Tx, col, row, text};
use serde::de::DeserializeOwned;

use crate::conn::{Conn, Feed};
use crate::model::Model;
use crate::protocol::{Command, Created, Event, Message};
use theme::Theme;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Link {
    Connecting,
    Up,
    Down,
}

#[derive(Clone)]
pub struct Client {
    conn: Arc<Conn>,
    handle: AppHandle<App>,
}

impl Client {
    pub fn new(conn: Arc<Conn>, handle: AppHandle<App>) -> Client {
        Client { conn, handle }
    }

    pub fn start(&self) {
        let handle = self.handle.clone();
        self.conn.clone().watch(move |feed| handle.update(move |s, tx| s.feed(feed, tx)));
    }

    fn call<T: DeserializeOwned + Send + 'static>(&self, command: Command, done: impl FnOnce(&mut App, T, &mut Tx) + Send + 'static) {
        let (conn, handle) = (self.conn.clone(), self.handle.clone());
        std::thread::spawn(move || {
            let result = conn.request::<T>(command);
            handle.update(move |s, tx| match result {
                Ok(value) => done(s, value, tx),
                Err(error) => s.notice = Some(error),
            });
        });
    }
}

pub struct App {
    pub model: Model,
    pub link: Link,
    pub selected: Option<String>,
    pub picking: Option<Vec<String>>,
    pub draft: TextEdit,
    pub notice: Option<String>,
    pub client: Option<Client>,
}

impl App {
    pub fn new(client: Option<Client>) -> App {
        App { model: Model::default(), link: Link::Connecting, selected: None, picking: None, draft: TextEdit::new(""), notice: None, client }
    }

    fn feed(&mut self, feed: Feed, tx: &mut Tx) {
        match feed {
            Feed::Up(snapshot) => {
                self.model.load(snapshot);
                self.link = Link::Up;
                self.notice = None;
                let keep = self.selected.clone().filter(|id| self.model.thread(id).is_some());
                let first = self.model.threads_by_activity().first().map(|t| t.id.clone());
                if let Some(id) = keep.or(first) {
                    self.select(id, tx);
                }
            }
            Feed::Event(event) => {
                let gone = matches!(&event, Event::Thread { thread_id, thread: None } if self.selected.as_ref() == Some(thread_id));
                self.model.apply(event);
                if gone {
                    self.selected = None;
                }
            }
            Feed::Down => self.link = Link::Down,
        }
    }

    pub fn select(&mut self, id: String, tx: &mut Tx) {
        self.picking = None;
        self.selected = Some(id.clone());
        if let Some(client) = &self.client {
            let command = Command::History { thread_id: id.clone(), before_seq: None, limit: None };
            client.call(command, move |s: &mut App, history: Vec<Message>, tx: &mut Tx| {
                s.model.history(&id, history);
                tx.scroll_to_bottom("messages");
            });
        }
        tx.scroll_to_bottom("messages");
    }

    pub fn new_chat(&mut self, tx: &mut Tx) {
        self.picking = Some(Vec::new());
        tx.focus("new-chat/bots", true);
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

    pub fn running(&self) -> bool {
        self.picking.is_none() && self.selected.as_deref().is_some_and(|id| self.model.is_running(id))
    }

    pub fn can_send(&self) -> bool {
        let has_text = !self.draft.text.trim().is_empty();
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
        self.draft.clear();
        self.notice = None;
        let Some(client) = self.client.clone() else { return };
        match (self.picking.take(), self.selected.clone()) {
            (Some(bots), _) => client.call(Command::Create { bots, title: None, text }, |s: &mut App, created: Created, tx: &mut Tx| {
                let id = created.thread.id.clone();
                s.model.upsert_thread(created.thread);
                s.model.add_message(created.message);
                s.select(id, tx);
            }),
            (None, Some(thread_id)) => client.call(Command::Send { thread_id, text }, |s: &mut App, message: Message, _: &mut Tx| s.model.add_message(message)),
            (None, None) => {}
        }
        tx.scroll_to_bottom("messages");
    }

    pub fn stop(&mut self) {
        if let (Some(client), Some(thread_id)) = (&self.client, self.selected.clone()) {
            client.call(Command::Stop { thread_id }, |_: &mut App, (): (), _: &mut Tx| {});
        }
    }
}

pub fn on_key(s: &mut App, key: &KeyEvent, tx: &mut Tx) -> bool {
    if key.is_command('n') {
        s.new_chat(tx);
        return true;
    }
    false
}

fn banner(t: &Theme) -> El {
    let c = &t.k.c.warning;
    row()
        .key("banner")
        .role("status")
        .label("Core is not running")
        .w_full()
        .h(32.0)
        .px(16.0)
        .center()
        .fill(c.bg)
        .child(text("Core is not running").font(t.meta).color(c.fg))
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

fn main_pane(s: &App, t: &Theme) -> El {
    if let Some(picked) = &s.picking {
        return col().w_full().grow(1.0).min_h(0.0).child(new_chat::view(s, picked, t)).child(composer::view(s, t));
    }
    if let Some(thread) = s.selected.as_deref().and_then(|id| s.model.thread(id)) {
        return col().w_full().grow(1.0).min_h(0.0).child(chat::view(s, thread, t)).child(composer::view(s, t));
    }
    if s.link == Link::Connecting {
        return placeholder(t, "Connecting to the core…", None);
    }
    if s.model.threads.is_empty() {
        return placeholder(t, "No chats yet. Start one with a bot.", Some(sidebar::new_chat_button(t, "new-chat-empty")));
    }
    placeholder(t, "Pick a chat, or start a new one.", None)
}

pub fn view(s: &App, cx: &mut Cx<App>) -> El {
    let t = theme::theme(cx.system_dark());
    let main = col()
        .key("main")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h_full()
        .min_h(0.0)
        .fill(t.page)
        .children((s.link == Link::Down).then(|| banner(&t)))
        .child(main_pane(s, &t));
    row().key("root").w_full().h_full().fill(t.page).child(sidebar::view(s, &t)).child(main)
}
