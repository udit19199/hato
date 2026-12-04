use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::process::{Child, Command as Process, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use hato::conn::{Conn, DOWN, REPLY_TIMEOUT};
use hato::launch::Launch;
use hato::protocol::{Command, Created, Message, Snapshot};
use hato::ui::{self, App, Client, Update};
use rune::render::{Gpu, OFFSCREEN_FORMAT, Offscreen, Renderer, write_png};
use rune::{ElementInfo, Env, Key, KeyEvent, Mods, Runtime};
use serde_json::Value;

const SIZE: (f32, f32) = (1100.0, 720.0);
const SCALE: f32 = 1.5;
const STEP: f64 = 0.05;
const WAIT: Duration = Duration::from_secs(20);
const ALPHA: &str = "alpha here. @beta please take over.";
const BETA: &str = "beta done, five words.";
const ROUTINE: &str = "---\nname: ping\ndescription: Says hello.\nhato:\n  version: 1\n  bots: [beta]\n  schedule: { every_minutes: 60 }\n---\n\nSay hello.\n";

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
static NEXT_DIR: AtomicU32 = AtomicU32::new(0);

fn core_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../core")
}

fn out_dir() -> PathBuf {
    std::env::var_os("HATO_E2E_OUT").map_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("target/e2e"), PathBuf::from)
}

fn bot_file(dir: &Path, name: &str, description: &str) {
    std::fs::create_dir_all(dir).expect("bots folder");
    let body = format!("---\nname: {name}\ndescription: {description}\n---\n\nYou are {name}.\n");
    std::fs::write(dir.join(format!("{name}.md")), body).expect("write bot file");
}

struct Core {
    child: Option<Child>,
    dir: PathBuf,
    model: Option<&'static str>,
}

impl Core {
    fn start(model: Option<&'static str>) -> Core {
        let dir = std::env::temp_dir().join(format!("he{}-{}", std::process::id(), NEXT_DIR.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        bot_file(&dir.join("ws/.agents/bots"), "alpha", "first");
        bot_file(&dir.join("ws/.agents/bots"), "beta", "second");
        std::fs::create_dir_all(dir.join("ws/.agents/hato/routines")).expect("routines folder");
        std::fs::write(dir.join("ws/.agents/hato/routines/ping.md"), ROUTINE).expect("write routine");
        let mut core = Core { child: None, dir, model };
        core.spawn();
        core
    }

    fn socket(&self) -> PathBuf {
        self.dir.join("state/control.sock")
    }

    fn workspace(&self) -> PathBuf {
        self.dir.join("ws")
    }

    fn spawn(&mut self) {
        let path = |p: &str| self.dir.join(p).to_string_lossy().into_owned();
        let mut command = Process::new("node");
        command
            .current_dir(core_dir())
            .env("HATO_SERVER_FAUX", "1")
            .args(["src/server.ts", "--state", &path("state"), "--workspace", &path("ws")])
            .args(["--models", &path("models.json"), "--auth", &path("auth.json")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(model) = self.model {
            command.args(["--model", model]);
        }
        self.child = Some(command.spawn().expect("spawn node"));
        let deadline = Instant::now() + Duration::from_secs(30);
        while std::os::unix::net::UnixStream::connect(self.socket()).is_err() {
            assert!(Instant::now() < deadline, "the core took no connection in 30 seconds");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn kill(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        self.kill();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Camera {
    gpu: Gpu,
    renderer: Renderer,
    target: Offscreen,
    size: (u32, u32),
}

struct Window {
    rt: Runtime<App>,
    inbox: Receiver<Update>,
    clock: f64,
    camera: Option<Camera>,
    wait: Duration,
}

fn plain(key: Key) -> KeyEvent {
    KeyEvent { key, mods: Mods::default() }
}

fn ancestors(all: &[ElementInfo], at: usize) -> impl Iterator<Item = &ElementInfo> {
    std::iter::successors(all[at].parent, |&i| all[i].parent).map(move |i| &all[i])
}

fn find_node<'a>(node: &'a Value, key: &str) -> Option<&'a Value> {
    if node["key"].as_str() == Some(key) {
        return Some(node);
    }
    node["children"].as_array()?.iter().find_map(|child| find_node(child, key))
}

impl Window {
    fn open(socket: &Path) -> Window {
        let conn = Arc::new(Conn::new(socket, REPLY_TIMEOUT));
        let launch = Launch::from_process(Some(socket.to_string_lossy().into_owned()), None, None);
        let (post, inbox) = channel::<Update>();
        let client = Client::new(conn, launch, Arc::new(move |update| {
            let _ = post.send(update);
        }));
        let starter = client.clone();
        let mut rt = rune::App::new(ui::spec()).init(move || App::new(Some(client))).headless_runtime(SIZE, Env::new(true, SCALE));
        rt.frame(0.0);
        starter.start();
        Window { rt, inbox, clock: 0.0, camera: None, wait: WAIT }
    }

    fn frame(&mut self) {
        self.clock += STEP;
        self.rt.frame(self.clock);
    }

    fn step(&mut self) -> bool {
        let update = self.inbox.try_recv().ok();
        let got = update.is_some();
        if let Some(update) = update {
            self.rt.update(move |s, tx| update(s, tx));
        }
        self.frame();
        got
    }

    fn until(&mut self, what: &str, done: impl Fn(&Window) -> bool) {
        let deadline = Instant::now() + self.wait;
        while !done(self) {
            if Instant::now() > deadline {
                panic!("timed out waiting for {what}; screen:\n{}", self.dump());
            }
            if !self.step() {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }

    fn settle(&mut self) {
        let quiet = Instant::now() + Duration::from_millis(300);
        while Instant::now() < quiet {
            if !self.step() {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }

    fn elements(&self) -> Vec<ElementInfo> {
        self.rt.elements().into_iter().filter(|e| !e.exiting).collect()
    }

    fn dump(&self) -> String {
        self.elements()
            .iter()
            .filter(|e| e.key.is_some() || e.label.is_some())
            .map(|e| format!("{} {:?} key={:?} text={:?}", e.role, e.label, e.key, e.text))
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn has(&self, key: &str) -> bool {
        self.elements().iter().any(|e| e.key.as_deref() == Some(key))
    }

    fn get(&self, key: &str) -> Option<ElementInfo> {
        self.elements().into_iter().find(|e| e.key.as_deref() == Some(key))
    }

    fn in_view(&self, key: &str) -> bool {
        let (Some(e), Some(view)) = (self.get(key), self.get("messages")) else { return false };
        e.rect[1] < view.rect[1] + view.rect[3] && e.rect[1] + e.rect[3] > view.rect[1]
    }

    fn label(&self, key: &str) -> Option<String> {
        self.get(key).and_then(|e| e.label)
    }

    fn shows_text(&self, text: &str) -> bool {
        self.elements().iter().any(|e| e.text.as_deref() == Some(text))
    }

    fn focused(&self) -> Option<ElementInfo> {
        self.elements().into_iter().find(|e| e.focused)
    }

    fn states(&self, key: &str) -> Vec<String> {
        let tree = self.rt.accessibility_json();
        find_node(&tree, key).and_then(|n| n["states"].as_array()).map_or_else(Vec::new, |s| s.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
    }

    fn draft(&self) -> String {
        self.elements().into_iter().find(|e| e.role == "textbox" && e.label.as_deref() == Some("Message")).and_then(|e| e.text).unwrap_or_default()
    }

    fn field(&self, label: &str) -> String {
        self.elements().into_iter().find(|e| e.role == "textbox" && e.label.as_deref() == Some(label)).and_then(|e| e.text).unwrap_or_default()
    }

    fn transcript(&self) -> Vec<String> {
        let all = self.elements();
        all.iter()
            .enumerate()
            .filter(|(i, e)| {
                let message = |e: &ElementInfo| e.key.as_deref().is_some_and(|k| k.starts_with("message/"));
                (e.role == "article" && message(e)) || (e.role == "text" && e.label.as_deref().is_some_and(|l| l.starts_with("You: ")) && ancestors(&all, *i).any(message))
            })
            .filter_map(|(_, e)| e.label.clone())
            .collect()
    }

    fn message_seqs(&self) -> Vec<u64> {
        self.elements().iter().filter_map(|e| e.key.as_deref()?.strip_prefix("message/")?.parse().ok()).collect()
    }

    fn chat_rows(&self) -> Vec<String> {
        self.elements().into_iter().filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with("thread/"))).filter_map(|e| e.label).collect()
    }

    fn row_key(&self, title: &str) -> Option<String> {
        self.elements().into_iter().find(|e| e.key.as_deref().is_some_and(|k| k.starts_with("thread/")) && e.label.as_deref().is_some_and(|l| l.starts_with(title))).and_then(|e| e.key)
    }

    fn streaming(&self, bot: &str) -> bool {
        let all = self.elements();
        let prefix = format!("run/{bot}/");
        all.iter().enumerate().any(|(i, e)| e.key.as_deref() == Some("md") && ancestors(&all, i).any(|a| a.key.as_deref().is_some_and(|k| k.starts_with(&prefix))))
    }

    fn key(&mut self, event: KeyEvent) {
        self.rt.key(event);
        self.frame();
    }

    fn cmd(&mut self, c: char) {
        self.key(KeyEvent { key: Key::Command(c), mods: Mods { cmd: true, ..Mods::default() } });
    }

    fn type_text(&mut self, text: &str) {
        for c in text.chars() {
            self.rt.key(plain(Key::Text(c.to_string())));
        }
        self.frame();
    }

    fn tab_to(&mut self, what: &str, target: impl Fn(&ElementInfo) -> bool) {
        for _ in 0..60 {
            if self.focused().is_some_and(|e| target(&e)) {
                return;
            }
            self.key(plain(Key::Tab));
        }
        panic!("Tab never reached {what}; screen:\n{}", self.dump());
    }

    fn press(&mut self, key: &str) {
        let (x, y) = self.rt.find(key).unwrap_or_else(|| panic!("{key} is on screen:\n{}", self.dump()));
        self.rt.pointer_move(x, y);
        self.rt.pointer_down(x, y);
        self.rt.pointer_up(x, y);
        self.frame();
    }

    fn shot(&mut self, name: &str) {
        let camera = self.camera.get_or_insert_with(|| {
            let gpu = Gpu::headless();
            let renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
            let size = ((SIZE.0 * SCALE) as u32, (SIZE.1 * SCALE) as u32);
            let target = Offscreen::new(&gpu.device, size.0, size.1);
            Camera { gpu, renderer, target, size }
        });
        for _ in 0..20 {
            self.clock += STEP;
            self.rt.frame(self.clock);
        }
        camera.renderer.render_runtime_to_offscreen(&camera.gpu.device, &camera.gpu.queue, &camera.target, &mut self.rt);
        let dir = out_dir();
        std::fs::create_dir_all(&dir).expect("png folder");
        write_png(&dir.join(format!("{name}.png")), camera.size.0, camera.size.1, &camera.target.read(&camera.gpu.device)).expect("write png");
    }
}

fn faux_ready() -> bool {
    let ok = Process::new("node").arg("--version").stdout(Stdio::null()).status().is_ok() && core_dir().join("node_modules").exists();
    if !ok {
        println!("skipped: needs node and npm ci in core/");
    }
    ok
}

fn journey(model: Option<&'static str>, body: impl FnOnce(&mut Core)) {
    if !faux_ready() {
        return;
    }
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let mut core = Core::start(model);
    body(&mut core);
}

fn ready(w: &mut Window) {
    w.until("the core's snapshot and settings", |w| {
        w.label("settings-row").is_some_and(|l| l != "Settings, Workspace and model") && (w.has("placeholder") || w.has("chat") || w.has("setup"))
    });
}

fn opened(core: &Core) -> Window {
    let mut w = Window::open(&core.socket());
    ready(&mut w);
    w
}

struct Ask {
    bots: Vec<String>,
    text: String,
    replies: Vec<(String, String)>,
}

struct Timing {
    first_text: Option<Duration>,
    reply: Duration,
}

fn said(transcript: &[String], bot: &str, text: &str) -> Vec<usize> {
    let lead = format!("{bot}: ");
    let text = text.to_lowercase();
    transcript.iter().enumerate().filter(|(_, l)| l.starts_with(&lead) && l.to_lowercase().contains(&text)).map(|(i, _)| i).collect()
}

fn replied(w: &Window, ask: &Ask) -> bool {
    let transcript = w.transcript();
    ask.replies.iter().all(|(bot, text)| !said(&transcript, bot, text).is_empty()) && !ask.replies.iter().any(|(bot, _)| w.elements().iter().any(|e| e.key.as_deref().is_some_and(|k| k.starts_with(&format!("run/{bot}/")))))
}

fn new_chat(w: &mut Window, name: &str, ask: &Ask) -> Timing {
    w.cmd('n');
    w.until("the New chat screen", |w| w.has("new-chat/bots") && ask.bots.iter().all(|b| w.has(&format!("bot/{b}"))));
    w.until("focus on a bot", |w| w.focused().is_some_and(|e| e.role == "checkbox"));
    for bot in &ask.bots {
        let key = format!("bot/{bot}");
        for _ in 0..20 {
            if w.focused().and_then(|e| e.key).as_deref() == Some(key.as_str()) {
                break;
            }
            w.key(plain(Key::Down));
        }
        assert_eq!(w.focused().and_then(|e| e.key), Some(key.clone()), "arrows reach {bot}");
        w.key(plain(Key::Text(" ".into())));
        assert!(w.states(&key).iter().any(|s| s == "checked"), "{bot} is ticked; states {:?}", w.states(&key));
    }
    w.tab_to("the composer", |e| e.role == "textbox" && e.label.as_deref() == Some("Message"));
    w.type_text(&ask.text);
    assert_eq!(w.draft(), ask.text);
    w.shot(&format!("{name}-1-typed"));
    let sent = Instant::now();
    w.key(plain(Key::Enter));
    let bubble = you(&ask.text);
    w.until("the user bubble", |w| w.transcript().first() == Some(&bubble));
    let mut first_text = None;
    let lead = ask.replies[0].0.clone();
    let deadline = sent + w.wait;
    let mut worked = false;
    while !replied(w, ask) {
        assert!(Instant::now() < deadline, "no reply in {:?}; screen:\n{}", w.wait, w.dump());
        worked |= w.has("working");
        if first_text.is_none() && w.streaming(&lead) {
            first_text = Some(sent.elapsed());
        }
        if !w.step() {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    let reply = sent.elapsed();
    assert!(worked, "the working indicator showed");
    assert!(w.draft().is_empty(), "the composer is cleared");
    w.settle();
    let transcript = w.transcript();
    let mut last = 0;
    for (bot, text) in &ask.replies {
        let at = said(&transcript, bot, text);
        assert_eq!(at.len(), 1, "{bot} replied once: {transcript:?}");
        assert!(at[0] > last, "{bot} replied in order: {transcript:?}");
        last = at[0];
    }
    let title: String = ask.text.chars().take(60).collect();
    let row = w.row_key(&title).unwrap_or_else(|| panic!("the sidebar lists {title}: {:?}", w.chat_rows()));
    assert_eq!(w.label(&row), Some(format!("{title}, {}", ask.bots.join(", "))));
    assert!(w.states(&row).iter().any(|s| s == "selected") || w.get(&row).is_some_and(|e| e.item_selected), "the new chat is selected");
    w.shot(&format!("{name}-2-replied"));
    Timing { first_text, reply }
}

fn faux_ask(bots: &[&str], text: &str, replies: &[(&str, &str)]) -> Ask {
    Ask {
        bots: bots.iter().map(|b| b.to_string()).collect(),
        text: text.into(),
        replies: replies.iter().map(|(b, t)| (b.to_string(), t.to_string())).collect(),
    }
}

fn you(text: &str) -> String {
    format!("You: {text}")
}

fn bot(name: &str, text: &str) -> String {
    format!("{name}: {text}")
}

#[test]
fn first_run_picks_a_model_by_keyboard() {
    journey(None, |core| {
        let mut w = opened(core);
        w.until("the set-up screen", |w| w.has("setup"));
        assert!(w.shows_text("Pick a model to start."));
        w.shot("first-run-1-setup");
        w.tab_to("the model menu", |e| e.role == "combobox");
        w.key(plain(Key::Text(" ".into())));
        w.until("the model search field", |w| w.focused().is_some_and(|e| e.role == "textbox" || e.role == "combobox") && w.elements().iter().any(|e| e.role == "option"));
        w.type_text("faux");
        w.shot("first-run-2-menu");
        w.key(plain(Key::Enter));
        w.until("the empty chat state", |w| !w.has("setup") && w.shows_text("No chats yet. Start one with a bot."));
        assert_eq!(w.label("settings-row"), Some("Settings, m".into()));
        assert!(w.has("new-chat-empty"));
        assert_eq!(w.focused().and_then(|e| e.key).as_deref(), Some("new-chat"), "focus moves on to New chat");
        w.shot("first-run-3-empty");
    });
}

#[test]
fn new_chat_replies_once_and_keeps_history_across_chats() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "new-chat", &faux_ask(&["alpha"], "hello alpha", &[("alpha", ALPHA)]));
        assert_eq!(w.transcript(), [you("hello alpha"), bot("alpha", ALPHA)]);
        let first = w.row_key("hello alpha").expect("first chat row");

        w.type_text("second message");
        w.key(plain(Key::Enter));
        w.until("the second reply", |w| w.transcript().len() == 4 && !w.has("working"));
        w.settle();
        let both = vec![you("hello alpha"), bot("alpha", ALPHA), you("second message"), bot("alpha", ALPHA)];
        assert_eq!(w.transcript(), both);
        w.shot("second-message-1-sent");

        new_chat(&mut w, "second-message-other", &faux_ask(&["beta"], "hello beta", &[("beta", BETA)]));
        w.press(&first);
        w.until("the first chat again", |w| w.label("chat-header").is_some() || w.transcript().len() == 4);
        w.settle();
        assert_eq!(w.transcript(), both);
        assert_eq!(w.message_seqs(), [1, 2, 3, 4]);
        w.shot("second-message-2-back");
    });
}

#[test]
fn group_chat_replies_in_order_once_each() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "group", &faux_ask(&["alpha", "beta"], "@alpha hello", &[("alpha", ALPHA), ("beta", BETA)]));
        assert_eq!(w.transcript(), [you("@alpha hello"), bot("alpha", ALPHA), bot("beta", BETA)]);
    });
}

#[test]
fn shift_enter_adds_a_line_and_enter_sends_both() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "multi-line-chat", &faux_ask(&["alpha"], "hi", &[("alpha", ALPHA)]));
        w.type_text("line one");
        w.key(KeyEvent { key: Key::Enter, mods: Mods { shift: true, ..Mods::default() } });
        w.type_text("line two");
        w.settle();
        assert_eq!(w.draft(), "line one\nline two");
        assert_eq!(w.transcript().len(), 2, "Shift+Enter sent nothing");
        w.shot("multi-line-1-draft");
        w.key(plain(Key::Enter));
        w.until("the two-line message and its reply", |w| w.transcript().len() == 4 && !w.has("working"));
        assert_eq!(w.transcript()[2], you("line one\nline two"));
        assert!(w.draft().is_empty());
        w.shot("multi-line-2-sent");
    });
}

#[test]
fn access_mode_lives_in_the_core() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "mode-chat", &faux_ask(&["alpha"], "mode please", &[("alpha", ALPHA)]));
        w.tab_to("the access control", |e| e.role == "radio");
        w.key(plain(Key::Home));
        w.key(plain(Key::Text(" ".into())));
        let checked = |w: &Window| w.elements().iter().any(|e| e.role == "radio" && e.label.as_deref() == Some("Supervised") && e.item_selected);
        w.until("Supervised in the header", checked);
        w.shot("mode-1-supervised");
        let row = w.row_key("mode please").expect("chat row");
        let mut other = opened(core);
        other.until("the chat in a second window", |o| o.has(&row));
        other.press(&row);
        other.until("Supervised in the second window", checked);
        other.until("the chat's messages in the second window", |o| {
            assert!(!o.shows_text("No messages yet."), "a chat with messages never says it has none");
            o.transcript() == [you("mode please"), bot("alpha", ALPHA)]
        });
        other.shot("mode-2-second-window");
    });
}

#[test]
fn members_add_a_bot_to_a_direct_chat() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "members-chat", &faux_ask(&["alpha"], "who is here", &[("alpha", ALPHA)]));
        w.press("members");
        w.until("the members strip", |w| w.has("member/beta"));
        w.press("member/beta");
        let row = w.row_key("who is here").expect("chat row");
        w.until("both members in the header", |w| w.shows_text("alpha, beta") && w.label(&row).as_deref() == Some("who is here, alpha, beta"));
        assert!(w.states("member/beta").iter().any(|s| s == "checked"));
        w.shot("members-1-both");
    });
}

#[test]
fn delete_asks_first_and_reaches_every_window() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "delete-chat", &faux_ask(&["alpha"], "delete me", &[("alpha", ALPHA)]));
        let row = w.row_key("delete me").expect("chat row");
        let mut other = opened(core);
        other.until("the chat in a second window", |o| o.has(&row));
        w.press("delete");
        w.until("the confirm step", |w| w.has("delete/confirm"));
        w.shot("delete-1-confirm");
        w.press("delete/confirm");
        w.until("the chat to leave the sidebar", |w| !w.has(&row));
        w.settle();
        assert!(!w.has(&row));
        w.shot("delete-2-gone");
        other.until("the chat to leave the second window", |o| !o.has(&row));
        let mut third = opened(core);
        third.settle();
        assert!(!third.has(&row), "a new window does not list it");
        other.shot("delete-3-second-window");
    });
}

#[test]
fn a_routine_runs_now_and_its_chat_appears() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        w.cmd('r');
        w.until("the routines page", |w| w.has("routine/ping/on"));
        assert_eq!(w.label("routines-row"), Some("Routines, 0 on".into()));
        w.tab_to("the routine switch", |e| e.key.as_deref() == Some("routine/ping/on"));
        w.key(plain(Key::Text(" ".into())));
        w.until("the routine switched on", |w| w.label("routines-row").as_deref() == Some("Routines, 1 on"));
        assert!(w.states("routine/ping/on").iter().any(|s| s == "checked"));
        w.shot("routines-1-on");
        w.press("routine/ping/run");
        w.until("the routine's chat in the sidebar", |w| w.row_key("ping").is_some());
        let row = w.row_key("ping").expect("routine row");
        w.press(&row);
        w.until("the bot's reply in the routine chat", |w| w.transcript().iter().any(|l| l == &bot("beta", BETA)) && !w.has("working"));
        w.settle();
        assert_eq!(w.transcript().iter().filter(|l| *l == &bot("beta", BETA)).count(), 1);
        w.shot("routines-2-ran");
    });
}

#[test]
fn settings_change_the_workspace_and_show_errors_under_the_field() {
    journey(Some("faux/m"), |core| {
        let other = core.dir.join("other");
        bot_file(&other.join(".agents/bots"), "delta", "fourth");
        let mut w = opened(core);
        w.cmd(',');
        w.until("the workspace field focused", |w| w.focused().is_some_and(|e| e.label.as_deref() == Some("Workspace folder")));
        assert_eq!(w.field("Workspace folder"), core.workspace().to_string_lossy());
        w.cmd('a');
        w.type_text(&other.to_string_lossy());
        w.press("settings/workspace/save");
        w.until("the new workspace saved", |w| w.label("settings/bots").as_deref() == Some("Bots loaded: 1"));
        assert_eq!(w.field("Workspace folder"), other.to_string_lossy());
        w.shot("settings-1-saved");
        w.cmd('n');
        w.until("the new bot on New chat", |w| w.has("bot/delta") && !w.has("bot/alpha"));
        w.shot("settings-2-new-chat");
        w.cmd(',');
        w.until("the workspace field focused", |w| w.focused().is_some_and(|e| e.label.as_deref() == Some("Workspace folder")));
        let missing = core.dir.join("missing");
        w.cmd('a');
        w.type_text(&missing.to_string_lossy());
        w.press("settings/workspace/save");
        let error = format!("The folder \"{}\" does not exist.", missing.display());
        w.until("the error under the field", |w| w.get("settings/workspace-group/error").and_then(|e| e.text).as_deref() == Some(error.as_str()));
        assert_eq!(w.field("Workspace folder"), missing.to_string_lossy());
        w.shot("settings-3-error");
    });
}

#[test]
fn losing_the_core_keeps_the_draft_and_comes_back() {
    journey(Some("faux/m"), |core| {
        let mut w = opened(core);
        new_chat(&mut w, "core-loss-chat", &faux_ask(&["alpha"], "stay with me", &[("alpha", ALPHA)]));
        let before = w.transcript();
        core.kill();
        w.until("the down line", |w| w.label("banner").as_deref() == Some(DOWN));
        w.type_text("unsent words");
        w.key(plain(Key::Enter));
        w.until("the failed send notice", |w| w.has("notice"));
        assert_eq!(w.draft(), "unsent words");
        w.shot("core-loss-1-down");
        core.spawn();
        w.wait = Duration::from_secs(30);
        let back = Instant::now();
        w.until("the down line to clear", |w| !w.has("banner"));
        println!("the down line cleared {:.2}s after the core came back", back.elapsed().as_secs_f64());
        w.settle();
        assert_eq!(w.draft(), "unsent words");
        assert_eq!(w.transcript(), before);
        w.key(plain(Key::Enter));
        w.until("the kept draft sent and answered", |w| w.transcript().len() == before.len() + 2 && !w.has("working"));
        assert_eq!(w.transcript()[before.len()..], [you("unsent words"), bot("alpha", ALPHA)]);
        assert!(!w.has("notice") && w.draft().is_empty());
        w.shot("core-loss-2-back");
    });
}

#[test]
fn a_long_history_pages_in_without_duplicates() {
    journey(Some("faux/m"), |core| {
        let conn = Conn::new(&core.socket(), REPLY_TIMEOUT);
        let created: Created = conn.request(Command::Create { bots: vec!["alpha".into()], title: Some("Long".into()), text: "message 1".into() }).expect("create");
        let thread_id = created.thread.id.clone();
        let long = "A long line that wraps. ".repeat(120);
        for i in 2..=120 {
            let text = if i == 60 { long.clone() } else { format!("message {i}") };
            conn.request::<Message>(Command::Send { thread_id: thread_id.clone(), text }).expect("send");
        }
        let deadline = Instant::now() + WAIT;
        while !conn.request::<Snapshot>(Command::Snapshot).expect("snapshot").running.is_empty() {
            assert!(Instant::now() < deadline, "the bot kept running");
            std::thread::sleep(Duration::from_millis(50));
        }
        let history: Vec<Message> = conn.request(Command::History { thread_id: thread_id.clone(), before_seq: None, limit: Some(1000) }).expect("history");
        let last = history.last().map(|m| m.seq).expect("messages");
        assert!(last >= 120, "120 posts and the replies are stored; got {last}");

        let mut w = opened(core);
        let row = format!("thread/{thread_id}");
        w.until("the long chat in the sidebar", |w| w.has(&row));
        w.press(&row);
        w.until("the newest page", |w| w.message_seqs().last() == Some(&last));
        w.settle();
        let seqs = w.message_seqs();
        assert_eq!(seqs, ((last - 49)..=last).collect::<Vec<_>>());
        assert!(w.in_view(&format!("message/{last}")), "the newest message is on screen");
        assert!(!w.in_view(&format!("message/{}", last - 49)), "the oldest loaded message is above the fold");
        w.shot("long-history-1-newest");
        let messages = w.get("messages").expect("message list");
        let (x, y) = (messages.rect[0] + messages.rect[2] / 2.0, messages.rect[1] + messages.rect[3] / 2.0);
        let deadline = Instant::now() + WAIT;
        while w.message_seqs().first() != Some(&1) {
            assert!(Instant::now() < deadline, "older pages never reached the first message; have {:?}", w.message_seqs().first());
            w.rt.wheel(x, y, 4000.0);
            w.step();
            let seqs = w.message_seqs();
            assert!(seqs.windows(2).all(|p| p[0] < p[1]), "messages are in order with no duplicates: {seqs:?}");
        }
        w.settle();
        assert_eq!(w.message_seqs(), (1..=last).collect::<Vec<_>>());
        let texts: Vec<String> = w.transcript();
        assert_eq!(texts.len() as u64, last);
        let wrapped = w.elements().into_iter().find(|e| e.label.as_deref() == Some(you(&long).as_str())).expect("the long message");
        assert!(wrapped.rect[3] > 100.0, "the long message wraps onto many lines");
        assert!(!w.has("older"));
        for _ in 0..40 {
            w.rt.wheel(x, y, 4000.0);
            w.step();
        }
        w.settle();
        assert!(w.in_view("message/1"), "the first message is on screen at the top");
        assert!(!w.in_view(&format!("message/{last}")), "the newest message is scrolled away");
        w.shot("long-history-2-top");
    });
}

fn report(name: &str, run: impl FnOnce() -> Timing) -> bool {
    match catch_unwind(AssertUnwindSafe(run)) {
        Ok(t) => {
            let first = t.first_text.map_or_else(|| "none seen".to_string(), |d| format!("{:.2}s", d.as_secs_f64()));
            println!("PASS {name}: first streamed text {first}, finished reply {:.2}s", t.reply.as_secs_f64());
            true
        }
        Err(error) => {
            let why = error.downcast_ref::<String>().cloned().or_else(|| error.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
            println!("FAIL {name}: {}", why.lines().next().unwrap_or(""));
            false
        }
    }
}

#[test]
#[ignore]
fn real_model() {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let socket = PathBuf::from(var("HATO_E2E_SOCKET"));
    let (lead, prompt, expect) = (var("HATO_E2E_BOT"), var("HATO_E2E_PROMPT"), var("HATO_E2E_EXPECT"));
    let second = std::env::var("HATO_E2E_SECOND").ok().filter(|b| !b.is_empty());
    let mut w = Window::open(&socket);
    w.wait = Duration::from_secs(120);
    ready(&mut w);
    let direct = Ask { bots: vec![lead.clone()], text: prompt.clone(), replies: vec![(lead.clone(), expect.clone())] };
    let mut passed = report("new-chat", || new_chat(&mut w, "new-chat", &direct));
    match second {
        Some(second) => {
            let group = Ask { bots: vec![lead.clone(), second], text: format!("@{lead} {prompt}"), replies: vec![(lead.clone(), expect)] };
            passed &= report("group", || new_chat(&mut w, "group", &group));
        }
        None => println!("SKIP group: the workspace has one bot"),
    }
    assert!(passed, "a journey failed");
}
