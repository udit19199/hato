use std::fmt::Write;
use std::path::Path;

use rune::render::{Gpu, OFFSCREEN_FORMAT, Offscreen, Renderer, write_png};
use rune::{ElementInfo, Env, Runtime};
use serde_json::json;

use crate::model::{Run, RunError, ToolUse};
use crate::protocol::{Ask, Audience, Author, Bot, Message, MessageKind, Mode, Routine, Snapshot, Thread, ThreadKind, ToolKind};
use crate::ui::{self, App, Link, Strip};

const SIZE: (f32, f32) = (1100.0, 720.0);
const SCALE: f32 = 2.0;
const SILENT_ROLES: [&str; 4] = ["", "none", "generic", "group"];

type Scene = (&'static str, fn() -> App);

fn bot(id: &str, description: &str) -> Bot {
    Bot { id: id.into(), description: description.into() }
}

fn thread(id: &str, title: &str, members: &[&str], at: &str) -> Thread {
    Thread {
        id: id.into(),
        kind: if members.len() > 1 { ThreadKind::Group } else { ThreadKind::Direct },
        title: title.into(),
        audience: Audience::Private,
        mode: Mode::Supervised,
        members: members.iter().map(|m| m.to_string()).collect(),
        parent_thread_id: None,
        routine_id: None,
        last_seq: 4,
        last_activity_at: at.into(),
        created_at: "2026-12-01T09:00:00Z".into(),
    }
}

fn said(thread_id: &str, seq: u64, author: Author, text: &str) -> Message {
    Message {
        id: format!("{thread_id}-{seq}"),
        thread_id: thread_id.into(),
        seq,
        episode_id: "e1".into(),
        author,
        kind: MessageKind::Chat,
        text: text.into(),
        created_at: "2026-12-04T09:00:00Z".into(),
    }
}

fn scout() -> Author {
    Author::Bot { bot_id: "scout".into() }
}

pub fn chat() -> App {
    let mut s = App::new(None);
    s.link = Link::Up;
    s.model.load(Snapshot {
        bots: vec![
            bot("scout", "Finds things on the web and in your files."),
            bot("scribe", "Drafts mail and notes in your voice."),
            bot("ledger", "Keeps track of bills, receipts and renewals."),
        ],
        threads: vec![
            thread("t1", "Trip to Lisbon", &["scout"], "2026-12-04T09:12:00Z"),
            thread("t2", "Weekly review", &["scribe", "ledger"], "2026-12-03T18:40:00Z"),
            thread("t3", "Renewals this month", &["ledger"], "2026-12-02T08:05:00Z"),
            thread("t4", "Draft for the landlord", &["scribe"], "2026-11-29T14:30:00Z"),
        ],
        ..Snapshot::default()
    });
    s.model.history(vec![
        said("t1", 1, Author::User, "Find me three quiet places to stay in Alfama for the second week of January."),
        said(
            "t1",
            2,
            scout(),
            "Here are three that fit: Casa Amora, a small guesthouse on a side street near the cathedral; Memmo Alfama, with a terrace over the river; and Santiago de Alfama, in a restored palace. All three are on pedestrian lanes, so nights are quiet.",
        ),
        said("t1", 3, Author::User, "Which one is closest to a tram stop?"),
        said("t1", 4, scout(), "Santiago de Alfama. The 28 tram stops at Largo das Portas do Sol, about two minutes on foot."),
    ]);
    s.selected = Some("t1".into());
    s
}

pub fn streaming() -> App {
    let mut s = chat();
    s.model.add_message(said("t1", 5, Author::User, "Book the cheapest of the three for Jan 12 to 19, and check the cancellation terms."));
    s.model.runs.push(Run {
        thread_id: "t1".into(),
        bot: "scout".into(),
        run: 7,
        text: "Casa Amora is the cheapest at 92 EUR a night. Free cancellation runs until".into(),
        tools: vec![
            ToolUse { name: "web_search".into(), ms: 840.0, is_error: false },
            ToolUse { name: "read".into(), ms: 120.0, is_error: false },
        ],
    });
    s
}

pub fn new_chat() -> App {
    let mut s = chat();
    s.picking = Some(vec!["scribe".into()]);
    s.draft = rune::TextEdit::new("Summarise this week's mail and list anything I owe.");
    s
}

pub fn empty() -> App {
    let mut s = App::new(None);
    s.link = Link::Up;
    s.model.load(Snapshot { bots: vec![bot("scout", "Finds things on the web and in your files.")], ..Snapshot::default() });
    s
}

pub fn ask() -> App {
    let mut s = chat();
    s.model.asks.push(Ask {
        id: "a1".into(),
        thread_id: "t1".into(),
        bot: "scout".into(),
        tool: "write".into(),
        input: json!({"path": "trips/lisbon.md", "content": "Santiago de Alfama, Jan 12 to 19", "overwrite": false}),
        tool_kind: ToolKind::Edit,
    });
    s
}

pub fn deny() -> App {
    let mut s = ask();
    s.denying = Some("a1".into());
    s.deny_note = rune::TextEdit::new("Keep it in the chat for now.");
    s
}

pub fn confirm_delete() -> App {
    let mut s = chat();
    s.strip = Strip::ConfirmDelete;
    s
}

pub fn members() -> App {
    let mut s = chat();
    s.strip = Strip::Members;
    s
}

pub fn older() -> App {
    let mut s = chat();
    let later = s.model.messages("t1")[2..].to_vec();
    s.model.messages.clear();
    s.model.history(later);
    s
}

pub fn run_error() -> App {
    let mut s = chat();
    s.model.add_message(said("t1", 5, Author::User, "Book the cheapest of the three for Jan 12 to 19."));
    s.model.errors.push(RunError { thread_id: "t1".into(), bot: "scout".into(), text: "The model provider refused the request: rate limit reached.".into() });
    s
}

pub fn markdown() -> App {
    let mut s = chat();
    s.model.add_message(said("t1", 5, Author::User, "Give me the plan for the first day."));
    s.model.add_message(said(
        "t1",
        6,
        scout(),
        "Here is a gentle first day:\n\n1. Coffee at **Café da Garagem**, then walk down to the river.\n2. Take the `28` tram from Martim Moniz.\n3. Dinner near Largo do Chafariz de Dentro.\n\nTimes, if you want them in a note:\n\n```\n09:00  coffee\n10:30  tram 28\n19:30  dinner\n```\n\nMore on the tram at [carris.pt](https://www.carris.pt).",
    ));
    s
}

pub fn routines() -> App {
    let mut s = chat();
    s.model.routines = vec![
        Routine { id: "morning-brief".into(), description: "Every weekday at 08:00, scout sums up mail, calendar and news.".into(), enabled: true },
        Routine { id: "renewals".into(), description: "On the first of each month, ledger lists what renews in the next 30 days.".into(), enabled: false },
    ];
    s.routines = true;
    s
}

pub fn no_routines() -> App {
    let mut s = chat();
    s.routines = true;
    s
}

pub fn down() -> App {
    let mut s = chat();
    s.link = Link::Down;
    s
}

fn depth(elements: &[ElementInfo], mut at: usize) -> usize {
    let mut depth = 0;
    while let Some(parent) = elements[at].parent {
        depth += 1;
        at = parent;
    }
    depth
}

fn dump(name: &str, rt: &Runtime<App>, out: &mut String) {
    let elements = rt.elements();
    let _ = writeln!(out, "# {name}");
    for (i, e) in elements.iter().enumerate() {
        if SILENT_ROLES.contains(&e.role) && e.label.is_none() {
            continue;
        }
        let indent = "  ".repeat(depth(&elements, i));
        let label = e.label.as_deref().or(e.text.as_deref()).unwrap_or("");
        let key = e.key.as_deref().unwrap_or("");
        let flags = [(e.focusable, " focusable"), (e.focused, " focused"), (e.item_selected, " selected")];
        let flags: String = flags.iter().filter(|(on, _)| *on).map(|(_, f)| *f).collect();
        let _ = writeln!(out, "{indent}{} \"{label}\" key={key}{flags}", e.role);
    }
    out.push('\n');
}

pub fn write(dir: &Path) -> Result<(), String> {
    let scenes: [Scene; 15] = [
        ("chat", chat),
        ("streaming", streaming),
        ("new-chat", new_chat),
        ("empty", empty),
        ("ask", ask),
        ("deny", deny),
        ("delete", confirm_delete),
        ("members", members),
        ("older", older),
        ("run-error", run_error),
        ("markdown", markdown),
        ("routines", routines),
        ("no-routines", no_routines),
        ("down", down),
        ("down-empty", || {
            let mut s = empty();
            s.link = Link::Down;
            s
        }),
    ];
    let gpu = Gpu::headless();
    let mut renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
    let (width, height) = ((SIZE.0 * SCALE) as u32, (SIZE.1 * SCALE) as u32);
    let target = Offscreen::new(&gpu.device, width, height);
    let mut tree = String::new();
    for ((scene, state), dark) in scenes.iter().flat_map(|scene| [(scene, true), (scene, false)]) {
        let name = format!("{scene}-{}", if dark { "dark" } else { "light" });
        let mut rt = Runtime::new(state(), ui::view, SIZE, Env::new(dark, SCALE));
        rt.frame(0.0);
        rt.settle_all();
        rt.frame(1.0);
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
        let path = dir.join(format!("{name}.png"));
        write_png(&path, width, height, &target.read(&gpu.device)).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
        dump(&name, &rt, &mut tree);
    }
    std::fs::write(dir.join("tree.txt"), tree).map_err(|e| format!("Could not write tree.txt: {e}"))
}
