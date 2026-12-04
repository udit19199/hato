use std::ffi::OsStr;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use hato::launch::{Launch, NO_CORE, NO_NODE, default_socket, find_core, find_node, last_line};

static SPAWNS: Mutex<()> = Mutex::new(());

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Dir {
        let dir = std::env::temp_dir().join(format!("hl-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        Dir(dir)
    }

    fn core(&self, name: &str, script: &str) -> PathBuf {
        let core = self.0.join(name);
        std::fs::create_dir_all(core.join("src")).expect("core folder");
        std::fs::write(core.join("src/server.ts"), script).expect("server.ts");
        core
    }

    fn root(&self) -> PathBuf {
        self.0.join("root")
    }

    fn home(&self) -> PathBuf {
        self.0.join("home")
    }

    fn fake_node(&self, name: &str, script: &str) -> PathBuf {
        let file = self.file(name);
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).expect("script");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).expect("mode");
        file
    }

    fn file(&self, name: &str) -> PathBuf {
        let file = self.0.join(name);
        std::fs::create_dir_all(file.parent().expect("parent")).expect("folder");
        std::fs::write(&file, "").expect("file");
        file
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn launch(dir: &Dir, core: Vec<PathBuf>, node: Vec<PathBuf>) -> Launch {
    Launch { socket: dir.0.join("state/s.sock"), starts: true, core_hints: core, node_hints: node, exe: dir.0.join("bin/hato"), path: None, root: dir.root(), home: dir.home() }
}

fn installs() -> Vec<&'static str> {
    let mut places = vec![
        "root/opt/homebrew/bin/node",
        "root/usr/local/bin/node",
        "home/.volta/bin/node",
        "home/.local/share/fnm/aliases/default/bin/node",
        "home/.fnm/aliases/default/bin/node",
        "home/.nvm/versions/node/v24.1.0/bin/node",
        "home/.asdf/shims/node",
        "home/.local/share/mise/shims/node",
    ];
    if cfg!(target_os = "linux") {
        places.extend(["root/usr/bin/node", "root/snap/bin/node"]);
    }
    places
}

fn found(dir: &Dir, path: Option<&OsStr>) -> Option<PathBuf> {
    find_node(&[], path, &dir.root(), &dir.home())
}

fn real_node() -> Option<PathBuf> {
    let found = Command::new("sh").args(["-c", "command -v node"]).stderr(Stdio::null()).output().ok()?;
    let path = String::from_utf8(found.stdout).ok()?;
    Some(PathBuf::from(path.trim())).filter(|p| p.is_file())
}

#[test]
fn the_default_socket_lives_in_the_state_folder() {
    let home = Path::new("/home/sam");
    if cfg!(target_os = "macos") {
        assert_eq!(default_socket(home, None), home.join("Library/Application Support/Hato/control.sock"));
    } else {
        assert_eq!(default_socket(home, None), home.join(".local/state/hato/control.sock"));
        assert_eq!(default_socket(home, Some("/x".into())), PathBuf::from("/x/hato/control.sock"));
    }
}

#[test]
fn the_core_is_found_by_flag_then_env_then_beside_the_exe_then_the_repo() {
    let dir = Dir::new("core");
    let exe = dir.0.join("app/client/target/debug/hato");
    std::fs::create_dir_all(dir.0.join("app/client/target/debug")).expect("exe folder");
    assert_eq!(find_core(&[], &exe), None);
    dir.core("app/core", "");
    assert_eq!(find_core(&[], &exe), Some(dir.0.join("app/client/target/debug/../../../core")));
    if cfg!(target_os = "macos") {
        dir.core("app/client/target/Resources/core", "");
        assert_eq!(find_core(&[], &exe), Some(dir.0.join("app/client/target/debug/../Resources/core")));
    }
    let beside = dir.core("app/client/target/debug/core", "");
    assert_eq!(find_core(&[], &exe), Some(beside));
    let env = dir.core("env", "");
    let flag = dir.core("flag", "");
    assert_eq!(find_core(std::slice::from_ref(&env), &exe), Some(env.clone()));
    assert_eq!(find_core(&[flag.clone(), env.clone()], &exe), Some(flag));
    assert_eq!(find_core(&[dir.0.join("missing"), env.clone()], &exe), Some(env));
}

#[test]
fn node_is_found_by_flag_then_env_then_path() {
    let dir = Dir::new("node");
    let on_path = dir.file("b/node");
    let path = std::env::join_paths([dir.0.join("a"), dir.0.join("b")]).expect("path");
    assert_eq!(found(&dir, None), None);
    assert_eq!(found(&dir, Some(&path)), Some(on_path));
    let env = dir.file("env/node");
    let flag = dir.file("flag/node");
    let (root, home) = (dir.root(), dir.home());
    assert_eq!(find_node(std::slice::from_ref(&env), Some(&path), &root, &home), Some(env.clone()));
    assert_eq!(find_node(&[flag.clone(), env], Some(&path), &root, &home), Some(flag));
}

#[test]
fn node_is_found_in_each_usual_install_place() {
    for place in installs() {
        let dir = Dir::new("place");
        assert_eq!(found(&dir, None), None);
        let node = dir.file(place);
        assert_eq!(found(&dir, None), Some(node), "{place}");
    }
}

#[test]
fn the_install_places_are_tried_in_order_after_the_path() {
    let dir = Dir::new("order");
    let places: Vec<PathBuf> = installs().into_iter().map(|place| dir.file(place)).collect();
    for place in &places {
        assert_eq!(found(&dir, None), Some(place.clone()));
        std::fs::remove_file(place).expect("remove");
    }
    assert_eq!(found(&dir, None), None);
    let installed = dir.file("root/usr/local/bin/node");
    let on_path = dir.file("bin/node");
    assert_eq!(found(&dir, Some(dir.0.join("bin").as_os_str())), Some(on_path));
    assert_eq!(found(&dir, None), Some(installed));
}

#[test]
fn the_newest_nvm_version_wins() {
    let dir = Dir::new("nvm");
    dir.file("home/.nvm/versions/node/v9.11.2/bin/node");
    dir.file("home/.nvm/versions/node/v24.9.1/bin/node");
    let newest = dir.file("home/.nvm/versions/node/v24.10.0/bin/node");
    dir.file("home/.nvm/versions/node/v22.20.0/bin/node");
    dir.file("home/.nvm/versions/node/notes/bin/node");
    std::fs::create_dir_all(dir.home().join(".nvm/versions/node/v25.0.0/lib")).expect("empty version");
    assert_eq!(found(&dir, None), Some(newest));
}

#[test]
fn a_node_older_than_24_is_refused_before_the_core_starts() {
    let _one = SPAWNS.lock().unwrap_or_else(|e| e.into_inner());
    let dir = Dir::new("old");
    let core = dir.core("core", "");
    let old = dir.fake_node("old/node", "echo v22.14.0");
    let plan = launch(&dir, vec![core], vec![old]);
    let mut started = false;
    assert_eq!(plan.run(|| started = true, |_| {}), Err("Node 24 or later is needed; found v22.".to_string()));
    assert!(started);
    assert!(!plan.log_file().exists());
}

#[test]
fn node_24_or_later_passes_the_version_check() {
    let _one = SPAWNS.lock().unwrap_or_else(|e| e.into_inner());
    let dir = Dir::new("new");
    let core = dir.core("core", "");
    let body = "if [ \"$1\" = --version ]; then echo v24.0.0; else echo \"[server] fake core ran\" >&2; exit 1; fi";
    let new = dir.fake_node("new/node", body);
    let plan = launch(&dir, vec![core], vec![new]);
    assert_eq!(plan.run(|| {}, |_| {}), Err("[server] fake core ran".to_string()));
}

#[test]
fn a_node_that_prints_no_version_is_reported() {
    let _one = SPAWNS.lock().unwrap_or_else(|e| e.into_inner());
    let dir = Dir::new("blank");
    let core = dir.core("core", "");
    let blank = dir.fake_node("blank/node", "echo hello");
    let plan = launch(&dir, vec![core], vec![blank.clone()]);
    assert_eq!(plan.run(|| {}, |_| {}), Err(format!("Could not read the Node version of {}.", blank.display())));
}

#[test]
fn the_core_is_found_in_the_bundle_layouts_the_scripts_build() {
    let dir = Dir::new("bundle");
    if cfg!(target_os = "macos") {
        let exe = dir.file("bundle/Hato.app/Contents/MacOS/hato");
        assert_eq!(find_core(&[], &exe), None);
        dir.core("bundle/Hato.app/Contents/Resources/core", "");
        assert_eq!(find_core(&[], &exe), Some(dir.0.join("bundle/Hato.app/Contents/MacOS/../Resources/core")));
    } else {
        let exe = dir.file("bundle/hato-linux/hato");
        assert_eq!(find_core(&[], &exe), None);
        let core = dir.core("bundle/hato-linux/core", "");
        assert_eq!(find_core(&[], &exe), Some(core));
    }
}

#[test]
fn the_last_log_line_skips_stack_frames_and_the_node_footer() {
    assert_eq!(last_line("[server] up\n[server] uncaught: boom\n"), Some("[server] uncaught: boom"));
    assert_eq!(last_line("file.ts:3\nError: no state folder\n    at main (file.ts:3:9)\n\nNode.js v26.14.0\n"), Some("Error: no state folder"));
    assert_eq!(last_line("\n  \n"), None);
}

#[test]
fn an_explicit_or_live_socket_only_connects() {
    let _one = SPAWNS.lock().unwrap_or_else(|e| e.into_inner());
    let dir = Dir::new("decide");
    let mut plan = launch(&dir, Vec::new(), Vec::new());
    assert!(plan.should_start());
    plan.starts = false;
    assert!(!plan.should_start());
    plan.starts = true;
    std::fs::create_dir_all(dir.0.join("state")).expect("state");
    let listener = UnixListener::bind(&plan.socket).expect("bind");
    assert!(!plan.should_start());
    drop(listener);
    assert!(plan.should_start());
    assert_eq!(plan.run(|| {}, |_| {}), Err(NO_NODE.to_string()));
    plan.starts = false;
    assert_eq!(plan.run(|| panic!("an explicit socket starts nothing"), |_| {}), Ok(()));
}

#[test]
fn a_missing_node_or_core_says_which() {
    let dir = Dir::new("missing");
    let node = dir.file("node");
    let plan = launch(&dir, Vec::new(), Vec::new());
    let mut started = false;
    assert_eq!(plan.run(|| started = true, |_| {}), Err(NO_NODE.to_string()));
    assert!(started);
    let plan = launch(&dir, Vec::new(), vec![node]);
    assert_eq!(plan.run(|| {}, |_| {}), Err(NO_CORE.to_string()));
}

#[test]
fn a_core_that_dies_at_once_reports_its_last_log_line() {
    let _one = SPAWNS.lock().unwrap_or_else(|e| e.into_inner());
    let Some(node) = real_node() else {
        println!("skipped: node is not installed");
        return;
    };
    let dir = Dir::new("dies");
    let core = dir.core("core", "console.log(\"[server] booting\");\nconsole.error(\"[server] cannot open the store\");\nprocess.exit(1);\n");
    let plan = launch(&dir, vec![core], vec![node]);
    std::fs::create_dir_all(dir.0.join("state/logs")).expect("logs");
    std::fs::write(plan.log_file(), "[server] an older run\n").expect("old log");
    assert_eq!(plan.run(|| {}, |_| {}), Err("[server] cannot open the store".to_string()));
    let log = std::fs::read_to_string(plan.log_file()).expect("log");
    assert_eq!(log, "[server] an older run\n[server] booting\n[server] cannot open the store\n");
}

#[test]
fn a_started_core_is_connected_and_an_early_exit_is_reported() {
    let _one = SPAWNS.lock().unwrap_or_else(|e| e.into_inner());
    let Some(node) = real_node() else {
        println!("skipped: node is not installed");
        return;
    };
    let dir = Dir::new("ready");
    let socket = dir.0.join("state/s.sock");
    let script = format!(
        "import {{ createServer }} from \"node:net\";\nimport {{ mkdirSync }} from \"node:fs\";\nmkdirSync({dir:?}, {{ recursive: true }});\nconst server = createServer(() => {{}}).listen({socket:?});\nsetTimeout(() => {{ console.error(\"[server] gave up\"); server.close(); process.exit(2); }}, 1500);\n",
        dir = dir.0.join("state").to_string_lossy(),
        socket = socket.to_string_lossy(),
    );
    let core = dir.core("core", &script);
    let plan = launch(&dir, vec![core], vec![node]);
    let (tx, exits) = channel();
    let began = Instant::now();
    assert_eq!(plan.run(|| {}, move |line| tx.send(line).expect("send")), Ok(()));
    assert!(began.elapsed() < Duration::from_secs(5));
    assert!(!plan.should_start());
    assert_eq!(exits.recv_timeout(Duration::from_secs(10)).ok(), Some("[server] gave up".to_string()));
}
