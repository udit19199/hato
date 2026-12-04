use std::collections::HashMap;

use crate::protocol::{Ask, Author, Bot, Event, Message, MessageKind, Routine, Snapshot, Thread};

#[derive(Clone, Debug, PartialEq)]
pub struct ToolUse {
    pub name: String,
    pub ms: f64,
    pub is_error: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub thread_id: String,
    pub bot: String,
    pub run: u64,
    pub text: String,
    pub tools: Vec<ToolUse>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Model {
    pub bots: Vec<Bot>,
    pub threads: Vec<Thread>,
    pub routines: Vec<Routine>,
    pub asks: Vec<Ask>,
    pub messages: HashMap<String, Vec<Message>>,
    pub runs: Vec<Run>,
}

impl Model {
    pub fn load(&mut self, snapshot: Snapshot) {
        let previous = std::mem::take(&mut self.runs);
        self.runs = snapshot
            .running
            .into_iter()
            .map(|r| {
                let same = previous.iter().find(|p| p.thread_id == r.thread_id && p.bot == r.bot_id && p.run == r.run);
                same.cloned().unwrap_or(Run { thread_id: r.thread_id, bot: r.bot_id, run: r.run, text: String::new(), tools: Vec::new() })
            })
            .collect();
        self.bots = snapshot.bots;
        self.threads = snapshot.threads;
        self.routines = snapshot.routines;
        self.asks = snapshot.asks;
        let threads = &self.threads;
        self.messages.retain(|id, _| threads.iter().any(|t| &t.id == id));
    }

    pub fn thread(&self, id: &str) -> Option<&Thread> {
        self.threads.iter().find(|t| t.id == id)
    }

    pub fn threads_by_activity(&self) -> Vec<&Thread> {
        let mut threads: Vec<&Thread> = self.threads.iter().collect();
        threads.sort_by(|a, b| b.last_activity_at.cmp(&a.last_activity_at));
        threads
    }

    pub fn messages(&self, thread_id: &str) -> &[Message] {
        self.messages.get(thread_id).map_or(&[], Vec::as_slice)
    }

    pub fn runs_in<'a>(&'a self, thread_id: &'a str) -> impl Iterator<Item = &'a Run> {
        self.runs.iter().filter(move |r| r.thread_id == thread_id)
    }

    pub fn is_running(&self, thread_id: &str) -> bool {
        self.runs_in(thread_id).next().is_some()
    }

    pub fn upsert_thread(&mut self, thread: Thread) {
        match self.threads.iter_mut().find(|t| t.id == thread.id) {
            Some(t) => *t = thread,
            None => self.threads.push(thread),
        }
    }

    pub fn history(&mut self, thread_id: &str, mut history: Vec<Message>) {
        let newest = history.last().map_or(0, |m| m.seq);
        let local = self.messages.remove(thread_id).unwrap_or_default();
        history.extend(local.into_iter().filter(|m| m.seq > newest));
        self.messages.insert(thread_id.to_string(), history);
    }

    pub fn add_message(&mut self, message: Message) {
        let list = self.messages.entry(message.thread_id.clone()).or_default();
        if list.iter().any(|m| m.id == message.id) {
            return;
        }
        if let Some(local) = list.iter_mut().rev().find(|m| m.id.is_empty() && m.author == message.author && m.text == message.text) {
            *local = message;
            return;
        }
        let at = list.partition_point(|m| m.seq <= message.seq);
        list.insert(at, message);
    }

    fn post(&mut self, thread_id: &str, author: Author, text: String) {
        let list = self.messages.entry(thread_id.to_string()).or_default();
        if list.last().is_some_and(|m| m.author == author && m.text == text) {
            return;
        }
        let seq = list.last().map_or(0, |m| m.seq) + 1;
        list.push(Message {
            id: String::new(),
            thread_id: thread_id.to_string(),
            seq,
            episode_id: String::new(),
            author,
            kind: MessageKind::Chat,
            text,
            created_at: String::new(),
        });
    }

    fn run_mut(&mut self, thread_id: String, bot: String, run: u64) -> &mut Run {
        let at = match self.runs.iter().position(|r| r.thread_id == thread_id && r.bot == bot && r.run == run) {
            Some(at) => at,
            None => {
                self.runs.push(Run { thread_id, bot, run, text: String::new(), tools: Vec::new() });
                self.runs.len() - 1
            }
        };
        &mut self.runs[at]
    }

    pub fn apply(&mut self, event: Event) {
        match event {
            Event::Thread { thread: Some(thread), .. } => self.upsert_thread(thread),
            Event::Thread { thread_id, thread: None } => {
                self.threads.retain(|t| t.id != thread_id);
                self.messages.remove(&thread_id);
                self.runs.retain(|r| r.thread_id != thread_id);
                self.asks.retain(|a| a.thread_id != thread_id);
            }
            Event::Message { thread_id, author, text } => {
                let author = Author::from_event(&author);
                if let Author::Bot { bot_id } = &author {
                    self.runs.retain(|r| !(r.thread_id == thread_id && &r.bot == bot_id));
                }
                self.post(&thread_id, author, text);
            }
            Event::RunStart { thread_id, bot, run } => {
                self.run_mut(thread_id, bot, run);
            }
            Event::Delta { thread_id, bot, run, text } => self.run_mut(thread_id, bot, run).text.push_str(&text),
            Event::Tool { thread_id, bot, run, name, ms, is_error } => {
                self.run_mut(thread_id, bot, run).tools.push(ToolUse { name, ms, is_error });
            }
            Event::RunEnd { thread_id, bot, run, text, error } => {
                self.runs.retain(|r| !(r.thread_id == thread_id && r.bot == bot && r.run == run));
                if let Some(text) = text.filter(|t| !t.is_empty()) {
                    self.post(&thread_id, Author::Bot { bot_id: bot }, text);
                }
                if let Some(error) = error {
                    self.post(&thread_id, Author::System, error);
                }
            }
            Event::Idle { thread_id } => self.runs.retain(|r| r.thread_id != thread_id),
            Event::Ask { thread_id, bot, id, tool, input, tool_kind, .. } => {
                if !self.asks.iter().any(|a| a.id == id) {
                    self.asks.push(Ask { id, thread_id, bot, tool, input, tool_kind });
                }
            }
            Event::Unknown => {}
        }
    }
}
