use std::convert::Infallible;
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::de::DeserializeOwned;

use crate::protocol::{Command, Event, EventLine, Request, Response, Snapshot};

const BACKOFF: [Duration; 4] = [
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(5),
];
pub const REPLY_TIMEOUT: Duration = Duration::from_secs(30);
pub const DOWN: &str = "Core is not running.";

pub enum Feed {
    Up(Snapshot),
    Event(Event),
    Down(String),
}

pub struct Conn {
    path: PathBuf,
    timeout: Duration,
    commands: Mutex<Option<BufReader<UnixStream>>>,
    next_id: AtomicU64,
}

pub fn socket_path(arg: Option<String>) -> PathBuf {
    if let Some(path) = arg.or_else(|| std::env::var("HATO_SOCKET").ok()) {
        return PathBuf::from(path);
    }
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    if cfg!(target_os = "macos") {
        return home.join("Library/Application Support/Hato/control.sock");
    }
    let state = std::env::var("XDG_STATE_HOME").map(PathBuf::from).unwrap_or_else(|_| home.join(".local/state"));
    state.join("hato/control.sock")
}

fn send_line(stream: &mut UnixStream, request: &Request) -> std::io::Result<()> {
    let mut line = serde_json::to_vec(request)?;
    line.push(b'\n');
    stream.write_all(&line)
}

fn read_response(reader: &mut BufReader<UnixStream>, id: u64) -> std::io::Result<Response> {
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Err(ErrorKind::UnexpectedEof.into());
        }
        if let Ok(response) = serde_json::from_str::<Response>(&line)
            && response.id == id
        {
            return Ok(response);
        }
    }
}

fn down(_: std::io::Error) -> String {
    DOWN.to_string()
}

impl Conn {
    pub fn new(path: &Path, timeout: Duration) -> Conn {
        Conn { path: path.to_path_buf(), timeout, commands: Mutex::new(None), next_id: AtomicU64::new(1) }
    }

    fn exchange(&self, held: &mut Option<BufReader<UnixStream>>, request: &Request) -> std::io::Result<Response> {
        let mut reader = match held.take() {
            Some(reader) => reader,
            None => {
                let stream = UnixStream::connect(&self.path)?;
                stream.set_read_timeout(Some(self.timeout))?;
                BufReader::new(stream)
            }
        };
        send_line(reader.get_mut(), request)?;
        let response = read_response(&mut reader, request.id)?;
        *held = Some(reader);
        Ok(response)
    }

    pub fn request<T: DeserializeOwned>(&self, command: Command) -> Result<T, String> {
        let request = Request { id: self.next_id.fetch_add(1, Ordering::Relaxed), command };
        let mut held = self.commands.lock().map_err(|_| DOWN.to_string())?;
        let response = self.exchange(&mut held, &request).map_err(|e| match e.kind() {
            ErrorKind::WouldBlock | ErrorKind::TimedOut => format!("The core did not reply within {:?}.", self.timeout),
            _ => DOWN.to_string(),
        })?;
        if !response.ok {
            return Err(response.error.unwrap_or_else(|| "The core refused the request.".into()));
        }
        serde_json::from_value(response.result).map_err(|e| format!("Core sent something this version cannot read: {e}"))
    }

    fn follow(&self, on: &mut impl FnMut(Feed)) -> Result<Infallible, String> {
        let mut stream = UnixStream::connect(&self.path).map_err(down)?;
        let request = Request { id: self.next_id.fetch_add(1, Ordering::Relaxed), command: Command::Events };
        send_line(&mut stream, &request).map_err(down)?;
        let mut reader = BufReader::new(stream);
        let response = read_response(&mut reader, request.id).map_err(down)?;
        if !response.ok {
            return Err(response.error.unwrap_or_else(|| DOWN.to_string()));
        }
        on(Feed::Up(self.request(Command::Snapshot)?));
        let mut line = String::new();
        let mut warned = false;
        loop {
            line.clear();
            if reader.read_line(&mut line).map_err(down)? == 0 {
                return Err(DOWN.to_string());
            }
            match serde_json::from_str::<EventLine>(&line) {
                Ok(EventLine { event }) => on(Feed::Event(event)),
                Err(error) if !warned => {
                    warned = true;
                    eprintln!("hato: skipping events this version cannot read; first: {error}: {}", line.trim_end());
                }
                Err(_) => {}
            }
        }
    }

    pub fn watch(self: Arc<Self>, mut on: impl FnMut(Feed) + Send + 'static) {
        std::thread::spawn(move || {
            let mut attempt = 0;
            loop {
                let Err(reason) = self.follow(&mut |feed| {
                    attempt = 0;
                    on(feed)
                });
                on(Feed::Down(reason));
                std::thread::sleep(BACKOFF[attempt.min(BACKOFF.len() - 1)]);
                attempt += 1;
            }
        });
    }
}
