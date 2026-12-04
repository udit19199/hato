# Hato client

The Rune window client for Hato, in Rust. It talks to the core over its Unix socket.

## Building

Run every command from `client/`. Builds use at most 2 jobs.

- Debug build: `cargo build`. The binary is `target/debug/hato`.
- Release build: `cargo build --release`. The binary is `target/release/hato`.
- Tests: `cargo test`.
- Snapshot mode: `target/release/hato --snapshot <dir>` writes PNGs of the screens to `<dir>`. It opens no window.
- Mac bundle: `bash scripts/bundle-macos.sh` builds `target/bundle/Hato.app`. It is ad-hoc signed, not notarised, and has no icon yet. The core and its production dependencies are copied to `Contents/Resources/core` (`scripts/copy-core.sh`).
- Linux bundle: `bash scripts/bundle-linux.sh <icon.png>` builds `target/bundle/hato-linux/` with the binary, `core/`, `hato.desktop` and the icon.
- Node: the client looks at `--node`, `HATO_NODE`, `PATH`, then the usual install places (Homebrew, Volta, fnm, nvm, asdf, mise; `/usr/bin` and snap on Linux). It needs Node 24 or later.
