use std::path::{Path, PathBuf};
use std::process::{Child, Command as Process, Stdio};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hato::conn::{Conn, Feed, REPLY_TIMEOUT};
use hato::model::Model;
use hato::protocol::{Author, Command, Created, Message, Mode, Routine, SettingKey, Settings, Thread};

struct Core {
    child: Child,
    dir: PathBuf,
}

impl Drop for Core {
    fn drop(&mut self) {
        let _ = Process::new("kill").arg("-TERM").arg(self.child.id().to_string()).status();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn bot_file(dir: &Path, name: &str, description: &str) {
    let body = format!("---\nname: {name}\ndescription: {description}\n---\n\nYou are {name}.\n");
    std::fs::write(dir.join(format!("{name}.md")), body).expect("write bot file");
}

fn start(core_dir: &Path) -> Core {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!("hato-{}-{}", std::process::id(), stamp % 1_000_000));
    let bots = dir.join("workspace/.agents/bots");
    std::fs::create_dir_all(&bots).expect("temp workspace");
    bot_file(&bots, "alpha", "first");
    bot_file(&bots, "beta", "second");
    let routines = dir.join("workspace/.agents/hato/routines");
    std::fs::create_dir_all(&routines).expect("routines folder");
    let routine = "---\nname: ping\ndescription: Says hello.\nhato:\n  version: 1\n  bots: [beta]\n  schedule: { every_minutes: 60 }\n---\n\nSay hello.\n";
    std::fs::write(routines.join("ping.md"), routine).expect("write routine");
    let path = |p: &str| dir.join(p).to_string_lossy().into_owned();
    let child = Process::new("node")
        .current_dir(core_dir)
        .env("HATO_SERVER_FAUX", "1")
        .args(["src/server.ts", "--model", "faux/m"])
        .args(["--models", &path("models.json"), "--auth", &path("auth.json")])
        .args(["--sessions", &path("state/sessions"), "--runs", &path("state/runs")])
        .args(["--state", &path("state"), "--workspace", &path("workspace")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn node");
    let core = Core { child, dir };
    let deadline = Instant::now() + Duration::from_secs(30);
    while !core.dir.join("state/control.sock").exists() {
        assert!(Instant::now() < deadline, "the core made no socket in 30 seconds");
        std::thread::sleep(Duration::from_millis(50));
    }
    core
}

fn pump(feeds: &Receiver<Feed>, model: &mut Model, done: impl Fn(&Model) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done(model) {
        let left = deadline.saturating_duration_since(Instant::now());
        match feeds.recv_timeout(left) {
            Ok(Feed::Event(event)) => model.apply(event),
            Ok(Feed::Up(snapshot)) => model.load(snapshot),
            Ok(Feed::Down(reason)) => panic!("the core went down: {reason}"),
            Err(_) => panic!("timed out; model: {model:#?}"),
        }
    }
}

fn said(model: &Model, thread_id: &str) -> Vec<(String, String)> {
    model
        .messages(thread_id)
        .iter()
        .map(|m| {
            let who = match &m.author {
                Author::User => "user".to_string(),
                Author::Bot { bot_id } => bot_id.clone(),
                Author::System => "system".to_string(),
            };
            (who, m.text.clone())
        })
        .collect()
}

fn pair(who: &str, text: &str) -> (String, String) {
    (who.to_string(), text.to_string())
}

const ALPHA: &str = "alpha here. @beta please take over.";
const BETA: &str = "beta done, five words.";

#[test]
fn the_client_drives_the_real_core() {
    let core_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../core");
    if Process::new("node").arg("--version").stdout(Stdio::null()).status().is_err() {
        println!("skipped: node is not installed");
        return;
    }
    if !core_dir.join("node_modules").exists() {
        println!("skipped: run npm ci in core/ first");
        return;
    }
    let core = start(&core_dir);
    let conn = Arc::new(Conn::new(&core.dir.join("state/control.sock"), REPLY_TIMEOUT));
    let (tx, feeds) = channel();
    conn.clone().watch(move |feed| {
        let _ = tx.send(feed);
    });
    let mut model = Model::default();
    pump(&feeds, &mut model, |m| !m.bots.is_empty());
    let bots: Vec<&str> = model.bots.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(bots, ["alpha", "beta"]);
    assert_eq!(model.routines, [Routine { id: "ping".into(), description: "Says hello.".into(), enabled: false }]);

    let direct: Created = conn.request(Command::Create { bots: vec!["alpha".into()], title: None, text: "hello".into() }).expect("create a chat");
    let direct_id = direct.thread.id.clone();
    model.upsert_thread(direct.thread);
    model.receive(direct.message);
    pump(&feeds, &mut model, |m| m.messages(&direct_id).len() == 2 && !m.is_running(&direct_id));
    assert_eq!(said(&model, &direct_id), [pair("user", "hello"), pair("alpha", ALPHA)]);

    let group: Created = conn
        .request(Command::Create { bots: vec!["alpha".into(), "beta".into()], title: None, text: "@alpha hello".into() })
        .expect("create a group");
    let group_id = group.thread.id.clone();
    model.upsert_thread(group.thread);
    model.receive(group.message);
    pump(&feeds, &mut model, |m| m.messages(&group_id).len() >= 3 && !m.is_running(&group_id));
    assert_eq!(said(&model, &group_id), [pair("user", "@alpha hello"), pair("alpha", ALPHA), pair("beta", BETA)]);
    assert_eq!(model.thread(&group_id).map(|t| t.last_seq), Some(3));
    assert_eq!(model.threads_by_activity().first().map(|t| t.id.as_str()), Some(group_id.as_str()));

    let history: Vec<Message> = conn.request(Command::History { thread_id: group_id.clone(), before_seq: None, limit: None }).expect("history");
    assert_eq!(history, model.messages(&group_id));
    let older: Vec<Message> = conn.request(Command::History { thread_id: group_id.clone(), before_seq: Some(3), limit: Some(1) }).expect("older page");
    assert_eq!(older.iter().map(|m| m.seq).collect::<Vec<_>>(), [2]);
    let mut paged = Model { threads: model.threads.clone(), ..Model::default() };
    paged.history(&group_id, history[2..].to_vec());
    assert!(paged.has_older(&group_id));
    paged.older(&group_id, older);
    paged.older(&group_id, history[..1].to_vec());
    assert_eq!(paged.messages(&group_id), model.messages(&group_id));
    assert!(!paged.has_older(&group_id));

    let moded: Thread = conn.request(Command::Mode { thread_id: direct_id.clone(), mode: Mode::Auto }).expect("mode");
    model.upsert_thread(moded);
    assert_eq!(model.thread(&direct_id).map(|t| t.mode), Some(Mode::Auto));
    let joined: Thread = conn.request(Command::Members { thread_id: direct_id.clone(), add: Some(vec!["beta".into()]), remove: None }).expect("members");
    model.upsert_thread(joined);
    assert_eq!(model.thread(&direct_id).map(|t| t.members.clone()), Some(vec!["alpha".to_string(), "beta".to_string()]));

    conn.request::<()>(Command::Delete { thread_id: direct_id.clone() }).expect("delete");
    pump(&feeds, &mut model, |m| m.thread(&direct_id).is_none());
    assert!(model.messages(&direct_id).is_empty());
    assert!(model.thread(&group_id).is_some());

    conn.request::<()>(Command::Routine { routine_id: "ping".into(), enabled: true }).expect("switch a routine on");
    pump(&feeds, &mut model, |m| m.routines.iter().all(|r| r.enabled));
    conn.request::<()>(Command::RoutineRun { routine_id: "ping".into() }).expect("run a routine");
    pump(&feeds, &mut model, |m| {
        m.threads.iter().any(|t| t.title == "ping" && m.messages(&t.id).iter().any(|x| x.text == BETA) && !m.is_running(&t.id))
    });

    bot_file(&core.dir.join("workspace/.agents/bots"), "gamma", "third");
    pump(&feeds, &mut model, |m| m.bots.iter().any(|b| b.id == "gamma"));

    let settings: Settings = conn.request(Command::Settings).expect("read settings");
    assert_eq!(model.settings.as_ref(), Some(&settings));
    assert_eq!(settings.model, "faux/m");
    assert_eq!(PathBuf::from(&settings.workspace), core.dir.join("workspace"));
    assert_eq!(PathBuf::from(&settings.state_dir), core.dir.join("state"));
    assert!(settings.models.iter().any(|m| m.id == "faux/m"));
    let refused = conn.request::<Settings>(Command::Set { key: SettingKey::Model, value: "faux/nope".into() });
    assert_eq!(refused, Err("Unknown model \"faux/nope\".".to_string()));
    let other = core.dir.join("other");
    std::fs::create_dir_all(other.join(".agents/bots")).expect("other workspace");
    bot_file(&other.join(".agents/bots"), "delta", "fourth");
    let moved: Settings = conn.request(Command::Set { key: SettingKey::Workspace, value: other.to_string_lossy().into_owned() }).expect("set workspace");
    assert_eq!(PathBuf::from(&moved.workspace), other);
    pump(&feeds, &mut model, |m| m.settings.as_ref().is_some_and(|s| s.workspace == moved.workspace) && m.bots.iter().map(|b| b.id.as_str()).eq(["delta"]));
    let next = settings.models.iter().find(|m| m.id != "faux/m").expect("a second model").clone();
    let changed: Settings = conn.request(Command::Set { key: SettingKey::Model, value: next.id.clone() }).expect("set the model");
    assert_eq!(changed.model, next.id);
    pump(&feeds, &mut model, |m| m.model_name() == Some(next.name.as_str()));
}
