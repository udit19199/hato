use std::ffi::{OsStr, OsString};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub const STARTING: &str = "Starting Hato…";
pub const NO_NODE: &str = "Node was not found. Install Node 24 or set HATO_NODE.";
pub const NO_CORE: &str = "Hato's core was not found.";
const STOPPED: &str = "Hato's core stopped.";
const EARLY: Duration = Duration::from_secs(5);
const READY_WAIT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(50);

pub struct Launch {
    pub socket: PathBuf,
    pub starts: bool,
    pub core_hints: Vec<PathBuf>,
    pub node_hints: Vec<PathBuf>,
    pub exe: PathBuf,
    pub path: Option<OsString>,
}

pub fn default_socket(home: &Path, xdg_state: Option<PathBuf>) -> PathBuf {
    if cfg!(target_os = "macos") {
        return home.join("Library/Application Support/Hato/control.sock");
    }
    xdg_state.unwrap_or_else(|| home.join(".local/state")).join("hato/control.sock")
}

pub fn find_core(hints: &[PathBuf], exe: &Path) -> Option<PathBuf> {
    let beside = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut dirs = hints.to_vec();
    dirs.push(beside.join("core"));
    if cfg!(target_os = "macos") {
        dirs.push(beside.join("../Resources/core"));
    }
    dirs.push(beside.join("../../../core"));
    dirs.into_iter().find(|dir| dir.join("src/server.ts").is_file())
}

pub fn find_node(hints: &[PathBuf], path: Option<&OsStr>) -> Option<PathBuf> {
    let on_path = path.into_iter().flat_map(std::env::split_paths).map(|dir| dir.join("node"));
    hints.iter().cloned().chain(on_path).find(|file| file.is_file())
}

pub fn last_line(log: &str) -> Option<&str> {
    log.lines().rev().map(str::trim_end).find(|line| !line.is_empty() && !line.starts_with(char::is_whitespace) && !line.starts_with("Node.js v"))
}

fn up(socket: &Path) -> bool {
    UnixStream::connect(socket).is_ok()
}

fn log_since(log: &Path, from: u64) -> String {
    let mut text = String::new();
    if let Ok(mut file) = File::open(log)
        && file.seek(SeekFrom::Start(from)).is_ok()
    {
        let _ = file.read_to_string(&mut text);
    }
    last_line(&text).unwrap_or(STOPPED).to_string()
}

impl Launch {
    pub fn from_process(socket_flag: Option<String>, core_flag: Option<String>, node_flag: Option<String>) -> Launch {
        let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
        let explicit = socket_flag.map(OsString::from).or_else(|| var("HATO_SOCKET"));
        let home = PathBuf::from(var("HOME").unwrap_or_default());
        let socket = explicit.clone().map_or_else(|| default_socket(&home, var("XDG_STATE_HOME").map(PathBuf::from)), PathBuf::from);
        let hints = |flag: Option<String>, env: &str| flag.map(OsString::from).into_iter().chain(var(env)).map(PathBuf::from).collect();
        Launch {
            socket,
            starts: explicit.is_none(),
            core_hints: hints(core_flag, "HATO_CORE"),
            node_hints: hints(node_flag, "HATO_NODE"),
            exe: std::env::current_exe().unwrap_or_default(),
            path: var("PATH"),
        }
    }

    pub fn state_dir(&self) -> PathBuf {
        self.socket.parent().map(Path::to_path_buf).unwrap_or_default()
    }

    pub fn log_file(&self) -> PathBuf {
        self.state_dir().join("logs/core.log")
    }

    pub fn should_start(&self) -> bool {
        self.starts && !up(&self.socket)
    }

    fn spawn(&self, node: &Path, core: &Path) -> Result<(Child, u64), String> {
        let log = self.log_file();
        let opened = log.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| OpenOptions::new().create(true).append(true).open(&log));
        let out = opened.map_err(|e| format!("Could not write {}: {e}", log.display()))?;
        let from = out.metadata().map_or(0, |m| m.len());
        let err = out.try_clone().map_err(|e| format!("Could not write {}: {e}", log.display()))?;
        let child = Command::new(node)
            .arg(core.join("src/server.ts"))
            .current_dir(core)
            .stdin(Stdio::null())
            .stdout(out)
            .stderr(err)
            .process_group(0)
            .spawn()
            .map_err(|e| format!("Could not start {}: {e}", node.display()))?;
        Ok((child, from))
    }

    pub fn run(&self, starting: impl FnOnce(), exited: impl FnOnce(String) + Send + 'static) -> Result<(), String> {
        if !self.should_start() {
            return Ok(());
        }
        starting();
        let node = find_node(&self.node_hints, self.path.as_deref()).ok_or(NO_NODE)?;
        let core = find_core(&self.core_hints, &self.exe).ok_or(NO_CORE)?;
        let began = Instant::now();
        let (mut child, from) = self.spawn(&node, &core)?;
        let log = self.log_file();
        while !up(&self.socket) && began.elapsed() < READY_WAIT {
            if let Ok(Some(_)) = child.try_wait() {
                return Err(log_since(&log, from));
            }
            std::thread::sleep(POLL);
        }
        std::thread::spawn(move || {
            if child.wait().is_ok() && began.elapsed() < EARLY {
                exited(log_since(&log, from));
            }
        });
        Ok(())
    }
}
