use std::collections::HashMap;

use crate::protocol::{Ask, Author, Bot, Event, Message, Routine, Settings, Snapshot, Thread};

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

#[derive(Clone, Debug, PartialEq)]
pub struct RunError {
    pub thread_id: String,
    pub bot: String,
    pub text: String,
}

fn run_thread(event: &Event) -> Option<&str> {
    match event {
        Event::RunStart { thread_id, .. }
        | Event::Delta { thread_id, .. }
        | Event::Tool { thread_id, .. }
        | Event::RunEnd { thread_id, .. }
        | Event::Idle { thread_id }
        | Event::Ask { thread_id, .. } => Some(thread_id),
        Event::Thread { .. } | Event::Message { .. } | Event::Bots { .. } | Event::Routines { .. } | Event::Settings { .. } => None,
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Model {
    pub bots: Vec<Bot>,
    pub threads: Vec<Thread>,
    pub routines: Vec<Routine>,
    pub asks: Vec<Ask>,
    pub messages: HashMap<String, Vec<Message>>,
    pub runs: Vec<Run>,
    pub errors: Vec<RunError>,
    pub settings: Option<Settings>,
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
        self.errors.retain(|e| threads.iter().any(|t| t.id == e.thread_id));
    }

    pub fn needs_model(&self) -> bool {
        self.settings.as_ref().is_some_and(|s| s.model.is_empty())
    }

    pub fn model_name(&self) -> Option<&str> {
        let settings = self.settings.as_ref()?;
        settings.models.iter().find(|m| m.id == settings.model).map(|m| m.name.as_str())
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

    pub fn has_older(&self, thread_id: &str) -> bool {
        self.messages(thread_id).first().is_some_and(|m| m.seq > 1)
    }

    pub fn last_user_text(&self, thread_id: &str) -> Option<&str> {
        self.messages(thread_id).iter().rev().find(|m| m.author == Author::User).map(|m| m.text.as_str())
    }

    pub fn runs_in<'a>(&'a self, thread_id: &'a str) -> impl Iterator<Item = &'a Run> {
        self.runs.iter().filter(move |r| r.thread_id == thread_id)
    }

    pub fn errors_in<'a>(&'a self, thread_id: &'a str) -> impl Iterator<Item = &'a RunError> {
        self.errors.iter().filter(move |e| e.thread_id == thread_id)
    }

    pub fn asks_in<'a>(&'a self, thread_id: &'a str) -> impl Iterator<Item = &'a Ask> {
        self.asks.iter().filter(move |a| a.thread_id == thread_id)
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

    pub fn remove_thread(&mut self, thread_id: &str) {
        self.threads.retain(|t| t.id != thread_id);
        self.messages.remove(thread_id);
        self.runs.retain(|r| r.thread_id != thread_id);
        self.asks.retain(|a| a.thread_id != thread_id);
        self.errors.retain(|e| e.thread_id != thread_id);
    }

    pub fn answered(&mut self, ask_id: &str) {
        self.asks.retain(|a| a.id != ask_id);
    }

    pub fn set_routine(&mut self, routine_id: &str, enabled: bool) {
        if let Some(routine) = self.routines.iter_mut().find(|r| r.id == routine_id) {
            routine.enabled = enabled;
        }
    }

    pub fn history(&mut self, thread_id: &str, page: Vec<Message>) {
        if self.thread(thread_id).is_none() {
            return;
        }
        let list = self.messages.entry(thread_id.to_string()).or_default();
        if let Some(first) = page.first().map(|m| m.seq)
            && !list.iter().any(|m| m.seq + 1 == first)
        {
            list.retain(|m| m.seq >= first);
        }
        self.older(thread_id, page);
    }

    pub fn older(&mut self, thread_id: &str, page: Vec<Message>) {
        if self.thread(thread_id).is_none() {
            return;
        }
        for message in page {
            self.insert(message);
        }
    }

    fn insert(&mut self, message: Message) {
        let list = self.messages.entry(message.thread_id.clone()).or_default();
        let at = list.partition_point(|m| m.seq < message.seq);
        if list.get(at).is_some_and(|m| m.seq == message.seq) {
            return;
        }
        list.insert(at, message);
    }

    pub fn receive(&mut self, message: Message) {
        let Some(thread) = self.threads.iter_mut().find(|t| t.id == message.thread_id) else { return };
        if message.seq > thread.last_seq {
            thread.last_seq = message.seq;
            thread.last_activity_at.clone_from(&message.created_at);
        }
        match &message.author {
            Author::User => self.errors.retain(|e| e.thread_id != message.thread_id),
            Author::Bot { bot_id } => self.runs.retain(|r| !(r.thread_id == message.thread_id && &r.bot == bot_id)),
            Author::System => {}
        }
        self.insert(message);
    }

    pub fn lost(&mut self) {
        self.runs.clear();
        self.asks.clear();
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
        if let Some(thread_id) = run_thread(&event)
            && self.thread(thread_id).is_none()
        {
            return;
        }
        match event {
            Event::Thread { thread: Some(thread), .. } => self.upsert_thread(thread),
            Event::Thread { thread_id, thread: None } => self.remove_thread(&thread_id),
            Event::Message { message } => self.receive(message),
            Event::RunStart { thread_id, bot, run } => {
                self.errors.retain(|e| !(e.thread_id == thread_id && e.bot == bot));
                self.run_mut(thread_id, bot, run);
            }
            Event::Delta { thread_id, bot, run, text } => self.run_mut(thread_id, bot, run).text.push_str(&text),
            Event::Tool { thread_id, bot, run, name, ms, is_error } => {
                self.run_mut(thread_id, bot, run).tools.push(ToolUse { name, ms, is_error });
            }
            Event::RunEnd { thread_id, bot, run, error } => {
                self.runs.retain(|r| !(r.thread_id == thread_id && r.bot == bot && r.run == run));
                self.asks.retain(|a| !(a.thread_id == thread_id && a.bot == bot));
                if let Some(text) = error {
                    self.errors.push(RunError { thread_id, bot, text });
                }
            }
            Event::Idle { thread_id } => self.runs.retain(|r| r.thread_id != thread_id),
            Event::Ask { thread_id, bot, id, tool, input } => {
                if !self.asks.iter().any(|a| a.id == id) {
                    self.asks.push(Ask { id, thread_id, bot, tool, input });
                }
            }
            Event::Bots { bots } => self.bots = bots,
            Event::Routines { routines } => self.routines = routines,
            Event::Settings { settings } => self.settings = Some(settings),
        }
    }
}
