# Client screens

The client renders off-screen: `snapshot.rs::write` builds each scene from fixtures, draws it at 1100x720 scale 2 in dark and light, writes a PNG per scene and one `tree.txt` with every element's role, label, key and focus/selected flags. Scene list and what to look at are in [the skill](../SKILL.md) step 4.

## What proves it

- `client/tests/ui.rs`: clicked paths, not pixels — the down banner, roles and labels for new-chat/send/bot/thread/routines-row, the header radios Supervised/Auto/Full access, delete confirm, the members strip, ask arguments and the deny note, allow, routines open and run-now, run error retry, the older loader, strips closing on select.
- `cargo clippy --all-targets -- -D warnings`: the build is clean.
- The render: every PNG opened and `tree.txt` read; look for a control with no label, no key, or text clipped by the frame.

## Driving it

`cd client && cargo run -p hato -- --snapshot target/verify`, then open the PNGs. Iterate on the views, rerun, and look again. Never fall back to a screen capture when a scene renders blank: fix the view or say what does not render off-screen.

Result: 30 PNGs and `tree.txt` written; every scene described in the report.
