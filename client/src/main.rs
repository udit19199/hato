use std::path::PathBuf;
use std::sync::Arc;

use hato::conn::{Conn, REPLY_TIMEOUT, socket_path};
use hato::ui::{self, App, Client};
use rune::AppSpec;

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
    let conn = Arc::new(Conn::new(&socket_path(flag(&args, "--socket")), REPLY_TIMEOUT));
    let app = rune::App::new(AppSpec {
        min_size: Some((640.0, 420.0)),
        on_key: Some(ui::on_key),
        ..AppSpec::new("Hato", (1100.0, 720.0), || App::new(None), ui::view)
    });
    let client = Client::new(conn, app.handle());
    let starter = client.clone();
    app.init(move || App::new(Some(client))).on_ready(move |_| starter.start()).run();
}
