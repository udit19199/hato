import { test } from "node:test";
import assert from "node:assert/strict";
import type { Mode, ToolKind } from "../src/domain.ts";
import { capMode, decide, neverAllowed, refusedSummary, toolKind } from "../src/permissions.ts";

const paths = { home: "/Users/udit", stateDir: "/Users/udit/.hato", cwd: "/Users/udit/Workspace/hato" };

test("toolKind: read tools", () => {
  const names = [
    "read",
    "grep",
    "ls",
    "find",
    "gmail_search",
    "gmail_read",
    "calendar_list",
    "list_bots",
    "list_threads",
    "read_thread",
    "search_threads",
  ];
  for (const name of names) assert.equal(toolKind({ name, input: {} }), "read", name);
});

test("toolKind: edit tools", () => {
  const names = [
    "write",
    "edit",
    "gmail_label",
    "gmail_draft",
    "send_to_thread",
    "create_thread",
    "set_members",
    "set_mode",
  ];
  for (const name of names) assert.equal(toolKind({ name, input: {} }), "edit", name);
});

test("toolKind: act tools and unknown tools", () => {
  for (const name of ["gmail_send", "calendar_delete", "bash", "notify_user", "gmail_nuke", "some_new_tool"]) {
    assert.equal(toolKind({ name, input: {} }), "act", name);
  }
});

test("toolKind: calendar tools without guests are edit", () => {
  for (const name of ["calendar_create", "calendar_update"]) {
    assert.equal(toolKind({ name, input: {} }), "edit", name);
    assert.equal(toolKind({ name, input: undefined }), "edit", name);
    assert.equal(toolKind({ name, input: { attendees: [] } }), "edit", name);
    assert.equal(toolKind({ name, input: { guests: [] } }), "edit", name);
    assert.equal(toolKind({ name, input: { attendees: [], guests: [] } }), "edit", name);
  }
});

test("toolKind: calendar tools with guests are act", () => {
  assert.equal(toolKind({ name: "calendar_create", input: { attendees: ["a@example.com"] } }), "act");
  assert.equal(toolKind({ name: "calendar_update", input: { attendees: ["a@example.com"] } }), "act");
  assert.equal(toolKind({ name: "calendar_create", input: { guests: ["a@example.com"] } }), "act");
  assert.equal(toolKind({ name: "calendar_update", input: { guests: ["a@example.com"] } }), "act");
  assert.equal(toolKind({ name: "calendar_create", input: {}, guests: true }), "act");
  assert.equal(toolKind({ name: "calendar_update", input: {}, guests: true }), "act");
});

test("toolKind: mcp tools follow readOnlyHint", () => {
  assert.equal(toolKind({ name: "mcp__notion_search", input: {}, readOnlyHint: true }), "read");
  assert.equal(toolKind({ name: "mcp__notion_search", input: {} }), "act");
  assert.equal(toolKind({ name: "mcp__notion_create", input: {}, readOnlyHint: false }), "act");
  assert.equal(toolKind({ name: "mcp__notion_create", input: {}, readOnlyHint: true }), "read");
});

test("capMode picks the narrower mode", () => {
  assert.equal(capMode("supervised"), "supervised");
  assert.equal(capMode("auto"), "auto");
  assert.equal(capMode("full"), "full");
  assert.equal(capMode("full", "supervised"), "supervised");
  assert.equal(capMode("full", "auto"), "auto");
  assert.equal(capMode("auto", "supervised"), "supervised");
  assert.equal(capMode("auto", "full"), "auto");
  assert.equal(capMode("supervised", "full"), "supervised");
  assert.equal(capMode("auto", "auto"), "auto");
  assert.equal(capMode("supervised", "supervised"), "supervised");
});

test("decide across mode x kind x unattended x allowedForChat", () => {
  const asks: Record<Mode, Record<ToolKind, boolean>> = {
    supervised: { read: false, edit: true, act: true },
    auto: { read: false, edit: false, act: true },
    full: { read: false, edit: false, act: false },
  };
  const modes: Mode[] = ["supervised", "auto", "full"];
  const kinds: ToolKind[] = ["read", "edit", "act"];
  let cases = 0;
  for (const mode of modes) {
    for (const kind of kinds) {
      for (const unattended of [false, true]) {
        for (const allowedForChat of [false, true]) {
          const expected = !asks[mode][kind] || allowedForChat ? "run" : unattended ? "refuse" : "ask";
          const label = mode + " " + kind + " unattended=" + unattended + " allowedForChat=" + allowedForChat;
          assert.equal(decide({ mode, kind, unattended, allowedForChat }), expected, label);
          cases += 1;
        }
      }
    }
  }
  assert.equal(cases, 36);
});

test("neverAllowed: sudo in every command position", () => {
  const commands = [
    "sudo rm -rf /tmp/junk",
    "ls; sudo reboot",
    "ls && sudo reboot",
    "cat x || sudo id",
    "echo hi | sudo tee /etc/hosts",
    "echo $(sudo whoami)",
    "echo `sudo whoami`",
    "cd /tmp && (sudo id)",
  ];
  for (const command of commands) {
    assert.notEqual(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});

test("neverAllowed: rm of protected roots", () => {
  const commands = [
    "rm -rf /",
    "rm -rf /*",
    "rm -rf ~",
    "rm -rf ~/",
    "rm -rf ~/*",
    "rm -rf $HOME",
    "rm -rf $HOME/",
    "rm -r /System",
    "rm -rf /System/*",
    "rm -fr /Library/",
    "rm -rf /usr /bin",
    "rm -rf /sbin",
    "rm -rf /etc",
    "rm -rf /var",
    "rm -rf /Applications",
    "rm -r /private",
    "cd /tmp; rm -rf /etc",
  ];
  for (const command of commands) {
    assert.notEqual(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});

test("neverAllowed: mkfs in any form", () => {
  const commands = ["mkfs", "mkfs.apfs /dev/disk0", "mkfs.ext4 /dev/sda1", "wipe; mkfs.btrfs /dev/nvme0n1"];
  for (const command of commands) {
    assert.notEqual(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});

test("neverAllowed: dd to a device", () => {
  const commands = ["dd of=/dev/disk0 if=img.dmg", "dd if=img.dmg of=/dev/rdisk2", "gzip -d x.gz | dd of=/dev/sda"];
  for (const command of commands) {
    assert.notEqual(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});

test("neverAllowed: fork bombs", () => {
  const commands = [
    ":(){ :|:& };:",
    "bomb(){ bomb|bomb& };bomb",
    "x ( ) { x | x & } ; x",
    "go(){  go |go&  };  go",
    "ls && f(){ f|f& };f",
  ];
  for (const command of commands) {
    assert.notEqual(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});

test("neverAllowed: file tools on protected paths", () => {
  const calls = [
    { name: "read", path: "~/.ssh/id_rsa" },
    { name: "write", path: "~/.ssh/authorized_keys" },
    { name: "edit", path: "~/Library/Keychains/login.keychain-db" },
    { name: "ls", path: "~/.ssh" },
    { name: "grep", path: "~/Library/Keychains" },
    { name: "find", path: "~/.ssh/" },
    { name: "read", path: "/Users/udit/.ssh/config" },
    { name: "read", path: "/Users/udit/.hato/state.db" },
    { name: "write", path: paths.stateDir + "/config.json" },
    { name: "read", path: "../../.ssh/id_ed25519" },
    { name: "edit", path: "../../.hato/x.json" },
  ];
  for (const call of calls) {
    assert.notEqual(neverAllowed({ name: call.name, input: { path: call.path } }, paths), undefined, call.path);
  }
});

test("neverAllowed: ordinary commands stay allowed", () => {
  const commands = [
    "rm -rf node_modules",
    "rm -rf ./build",
    "rm -r /tmp/junk",
    "rm -f notes.txt",
    "echo sudo",
    "grep sudo README.md",
    "rm -rf ~/notes/sudo",
    "rm -rf sudo-notes",
    "dd of=/tmp/img.dmg if=/dev/zero",
    "git commit -m 'avoid sudo in docs'",
    "echo 'a; b | c & d'",
    "ls ~/Library",
    "f(){ echo hi; }",
  ];
  for (const command of commands) {
    assert.equal(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});

test("neverAllowed: ordinary paths stay allowed", () => {
  const calls = [
    { name: "read", path: "/Users/udit/Workspace/hato/core/src/domain.ts" },
    { name: "write", path: "~/Documents/notes.md" },
    { name: "read", path: "~/Library/Keychains-backup/file" },
    { name: "edit", path: "~/.sshrc" },
    { name: "read", path: "/Users/udit/.hato-backup/x.json" },
    { name: "ls", path: "." },
    { name: "grep", path: "src" },
  ];
  for (const call of calls) {
    assert.equal(neverAllowed({ name: call.name, input: { path: call.path } }, paths), undefined, call.path);
  }
});

test("neverAllowed: read without path is allowed", () => {
  assert.equal(neverAllowed({ name: "ls", input: {} }, paths), undefined);
  assert.equal(neverAllowed({ name: "notify_user", input: { text: "hi" } }, paths), undefined);
});

test("refusedSummary", () => {
  assert.equal(refusedSummary([]), "");
  const one = refusedSummary([{ tool: "gmail_send", label: "send mail" }]);
  assert.match(one, /gmail_send/);
  assert.match(one, /send mail/);
  const two = refusedSummary([
    { tool: "gmail_send", label: "send mail" },
    { tool: "bash", label: "run command" },
  ]);
  assert.match(two, /gmail_send/);
  assert.match(two, /bash/);
});

test("quoted targets, full command paths and parents of the home folder are blocked", () => {
  for (const command of ['rm -rf "$HOME"', "rm -rf '/'", "/usr/bin/sudo ls", "rm -rf /Users", "rm -rf /Users/", "/bin/rm -rf ~"]) {
    assert.notEqual(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
  for (const command of ['rm -rf "./build"', "rm -rf /Users/udit/Workspace/hato/build", "ls /usr/bin/sudo"]) {
    assert.equal(neverAllowed({ name: "bash", input: { command } }, paths), undefined, command);
  }
});
