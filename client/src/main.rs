use std::path::PathBuf;
use std::sync::Arc;

use hato::conn::{Conn, REPLY_TIMEOUT};
use hato::launch::Launch;
use hato::ui::{self, App, Client};

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|at| args.get(at + 1)).cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(dir) = flag(&args, "--snapshot") {
        if let Err(error) = hato::snapshot::write(&PathBuf::from(dir)) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    let launch = Launch::from_process(flag(&args, "--socket"), flag(&args, "--core"), flag(&args, "--node"));
    let conn = Arc::new(Conn::new(&launch.socket, REPLY_TIMEOUT));
    let app = rune::App::new(ui::spec());
    let handle = app.handle();
    let client = Client::new(conn, launch, Arc::new(move |update| handle.update(update)));
    let starter = client.clone();
    app.init(move || App::new(Some(client))).on_ready(move |_| starter.start()).run();
}
