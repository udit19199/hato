use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bot {
    pub id: String,
    pub description: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Supervised,
    Auto,
    Full,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub title: String,
    pub mode: Mode,
    pub members: Vec<String>,
    pub last_seq: u64,
    pub last_activity_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Author {
    User,
    #[serde(rename_all = "camelCase")]
    Bot { bot_id: String },
    System,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageKind {
    Chat,
    Handoff,
    HandoffResult,
    RoutinePrompt,
    EpisodeBreak,
    #[serde(other)]
    Other,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub thread_id: String,
    pub seq: u64,
    pub author: Author,
    pub kind: MessageKind,
    pub text: String,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Routine {
    pub id: String,
    pub description: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    pub thread_id: String,
    pub bot: String,
    pub tool: String,
    #[serde(default)]
    pub input: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Running {
    pub thread_id: String,
    pub bot_id: String,
    pub run: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub bots: Vec<Bot>,
    pub threads: Vec<Thread>,
    pub routines: Vec<Routine>,
    pub asks: Vec<Ask>,
    pub running: Vec<Running>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelChoice {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub workspace: String,
    pub model: String,
    pub memory: String,
    pub state_dir: String,
    pub models: Vec<ModelChoice>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingKey {
    Workspace,
    Model,
    Memory,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Created {
    pub thread: Thread,
    pub message: Message,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Allow,
    AllowChat,
    Deny,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum Command {
    Snapshot,
    #[serde(rename_all = "camelCase")]
    History {
        thread_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        before_seq: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    Send { thread_id: String, text: String },
    Create {
        bots: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Stop { thread_id: String },
    #[serde(rename_all = "camelCase")]
    Delete { thread_id: String },
    #[serde(rename_all = "camelCase")]
    Members {
        thread_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        add: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        remove: Option<Vec<String>>,
    },
    #[serde(rename_all = "camelCase")]
    Mode { thread_id: String, mode: Mode },
    #[serde(rename_all = "camelCase")]
    Answer {
        ask_id: String,
        decision: Decision,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Routine { routine_id: String, enabled: bool },
    #[serde(rename_all = "camelCase")]
    RoutineRun { routine_id: String },
    Settings,
    Set { key: SettingKey, value: String },
    Events,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Request {
    pub id: u64,
    #[serde(flatten)]
    pub command: Command,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Response {
    pub id: u64,
    pub ok: bool,
    #[serde(default)]
    pub result: Value,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    #[serde(rename_all = "camelCase")]
    Thread {
        thread_id: String,
        #[serde(default)]
        thread: Option<Thread>,
    },
    Message { message: Message },
    #[serde(rename_all = "camelCase")]
    RunStart { thread_id: String, bot: String, run: u64 },
    #[serde(rename_all = "camelCase")]
    Delta { thread_id: String, bot: String, run: u64, text: String },
    #[serde(rename_all = "camelCase")]
    Tool {
        thread_id: String,
        bot: String,
        run: u64,
        name: String,
        #[serde(default)]
        ms: f64,
        #[serde(default)]
        is_error: bool,
    },
    #[serde(rename_all = "camelCase")]
    RunEnd {
        thread_id: String,
        bot: String,
        run: u64,
        #[serde(default)]
        error: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Idle { thread_id: String },
    #[serde(rename_all = "camelCase")]
    Ask {
        thread_id: String,
        bot: String,
        id: String,
        tool: String,
        #[serde(default)]
        input: Value,
    },
    Bots { bots: Vec<Bot> },
    Routines { routines: Vec<Routine> },
    Settings { settings: Settings },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EventLine {
    pub event: Event,
}
