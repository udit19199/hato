import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { mailTools } from "../src/mail.ts";

class Wire extends Duplex {
  peer: Wire | undefined;
  _read() {}
  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.peer?.push(chunk);
    done();
  }
}

type Mail = { headers: string[]; body: string; flags: string; labels: string };

const messages: Record<string, Mail> = {
  "101": {
    headers: [
      "From: Alice <alice@example.com>",
      "To: bob@example.com",
      "Cc: carol@example.com",
      "Subject: Hello there",
      "Date: Mon, 1 Dec 2026 10:00:00 +0000",
      "Message-ID: <original@hato.local>",
      "References: <root@hato.local>",
    ],
    body: "Welcome to the team.",
    flags: "\\Seen",
    labels: '"\\Inbox" "\\Important"',
  },
  "102": {
    headers: ["From: Bob <bob@example.com>", "Subject: Second", "Date: Tue, 2 Dec 2026 09:00:00 +0000"],
    body: "Another message.",
    flags: "",
    labels: '"\\Inbox"',
  },
};

class FakeImap {
  client: Duplex;
  server: Duplex;
  lines: string[] = [];
  literals: string[] = [];
  stores: string[] = [];
  logins = 0;
  reject = false;
  buffer = "";
  need = 0;
  tag = "";

  constructor() {
    const a = new Wire();
    const b = new Wire();
    a.peer = b;
    b.peer = a;
    this.client = a;
    this.server = b;
    b.on("data", (data: Buffer) => this.receive(data));
    this.send("* OK Gmail ready");
  }

  send(text: string) {
    this.server.write(Buffer.from(`${text}\r\n`, "latin1"));
  }

  receive(data: Buffer) {
    this.buffer += data.toString("latin1");
    for (;;) {
      if (this.need > 0) {
        if (this.buffer.length < this.need) return;
        this.literals.push(this.buffer.slice(0, this.need));
        this.buffer = this.buffer.slice(this.need + 2);
        this.need = 0;
        this.send(`${this.tag} OK APPEND completed`);
        continue;
      }
      const end = this.buffer.indexOf("\r\n");
      if (end < 0) return;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      this.command(line);
    }
  }

  command(line: string) {
    this.lines.push(line);
    const tag = line.slice(0, line.indexOf(" "));
    if (line.includes(" LOGIN ")) {
      this.logins++;
      this.send(this.reject ? `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials` : `${tag} OK LOGIN completed`);
    } else if (line.includes(" LIST ")) {
      this.send('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"');
      this.send('* LIST (\\HasNoChildren \\Drafts) "/" "[Gmail]/Drafts"');
      this.send(`${tag} OK LIST completed`);
    } else if (line.includes(" UID SEARCH ")) {
      this.send("* SEARCH 101 102");
      this.send(`${tag} OK SEARCH completed`);
    } else if (line.includes(" UID FETCH ")) {
      this.fetch(line, tag);
    } else if (line.includes(" UID STORE ")) {
      this.stores.push(line);
      this.send(`${tag} OK STORE completed`);
    } else if (line.includes(" APPEND ")) {
      this.need = Number(/\{(\d+)\}$/.exec(line)?.[1]);
      this.tag = tag;
      this.send("+ go ahead");
    } else {
      this.send(`${tag} OK done`);
    }
  }

  fetch(line: string, tag: string) {
    const ids = /UID FETCH ([0-9,]+)/.exec(line)?.[1].split(",") ?? [];
    const head = line.includes("HEADER.FIELDS");
    ids.forEach((id, n) => {
      const mail = messages[id];
      const raw = `${mail.headers.join("\r\n")}\r\n\r\n${head ? "" : mail.body}`;
      this.server.write(
        Buffer.from(
          `* ${n + 1} FETCH (UID ${id} FLAGS (${mail.flags}) X-GM-LABELS (${mail.labels}) BODY[${head ? "HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID REFERENCES TO CC)" : ""}] {${Buffer.byteLength(raw, "latin1")}}\r\n${raw})\r\n`,
          "latin1",
        ),
      );
    });
    this.send(`${tag} OK FETCH completed`);
  }
}

class FakeSmtp {
  client: Duplex;
  server: Duplex;
  lines: string[] = [];
  buffer = "";
  data: string[] | undefined;
  message = "";

  constructor() {
    const a = new Wire();
    const b = new Wire();
    a.peer = b;
    b.peer = a;
    this.client = a;
    this.server = b;
    b.on("data", (chunk: Buffer) => this.receive(chunk));
    this.send("220 smtp.gmail.com ESMTP");
  }

  send(text: string) {
    this.server.write(Buffer.from(`${text}\r\n`, "latin1"));
  }

  receive(data: Buffer) {
    this.buffer += data.toString("latin1");
    for (;;) {
      const end = this.buffer.indexOf("\r\n");
      if (end < 0) return;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      this.command(line);
    }
  }

  command(line: string) {
    if (this.data) {
      if (line === ".") {
        this.message = this.data.join("\r\n");
        this.data = undefined;
        this.send("250 OK queued");
      } else {
        this.data.push(line);
      }
      return;
    }
    this.lines.push(line);
    if (line.startsWith("EHLO")) {
      this.send("250-smtp.gmail.com at your service");
      this.send("250 AUTH PLAIN");
    } else if (line.startsWith("AUTH PLAIN")) {
      this.send("235 Accepted");
    } else if (line === "DATA") {
      this.data = [];
      this.send("354 go ahead");
    } else {
      this.send("250 OK");
    }
  }
}

function harness(options: { reject?: boolean } = {}) {
  const imaps: FakeImap[] = [];
  const smtps: FakeSmtp[] = [];
  const account = { user: "user@example.com", password: "secret-app-password" };
  const mail = mailTools({
    account: async () => account,
    connect: (host: string, port: number) => {
      if (host === "imap.gmail.com" && port === 993) {
        const fake = new FakeImap();
        fake.reject = options.reject ?? false;
        imaps.push(fake);
        return fake.client;
      }
      const fake = new FakeSmtp();
      smtps.push(fake);
      return fake.client;
    },
  });
  const run = async (name: string, params: unknown) => {
    const tool = mail.tools.find((item) => item.name === name);
    assert.ok(tool, `no tool ${name}`);
    return tool.execute("call", params, undefined, undefined, undefined as never);
  };
  const text = async (name: string, params: unknown) => {
    const [first] = (await run(name, params)).content;
    assert.ok(first.type === "text");
    return JSON.parse(first.text);
  };
  return { ...mail, imaps, smtps, account, run, text };
}

test("search then read share one connection and one login", async () => {
  const mail = harness();
  const found = await mail.text("gmail_search", { query: "from:bob" });
  assert.deepEqual(
    found.map((item: { id: string }) => item.id),
    ["102", "101"],
  );
  assert.equal(found[1].from, "Alice <alice@example.com>");
  assert.equal(found[1].subject, "Hello there");
  assert.equal(found[1].unread, false);
  assert.equal(found[0].unread, true);

  const read = await mail.text("gmail_read", { id: "101" });
  assert.equal(read.body, "Welcome to the team.");
  assert.equal(read.to, "bob@example.com");
  assert.equal(read.cc, "carol@example.com");
  assert.equal(mail.imaps.length, 1);
  assert.equal(mail.imaps[0].logins, 1);
  mail.close();
});

test("reconnects after the peer drops", async () => {
  const mail = harness();
  await mail.text("gmail_search", { query: "from:bob" });
  const first = mail.imaps[0];
  const closed = new Promise((resolve) => first.client.once("close", resolve));
  first.client.destroy();
  await closed;

  const read = await mail.text("gmail_read", { id: "102" });
  assert.equal(read.body, "Another message.");
  assert.equal(mail.imaps.length, 2);
  assert.equal(mail.imaps[1].logins, 1);
  mail.close();
});

test("label changes labels and flags", async () => {
  const mail = harness();
  const changed = await mail.text("gmail_label", { ids: ["101", "102"], add: ["STARRED"], remove: ["INBOX"] });
  assert.deepEqual(changed, { changed: 2 });
  assert.ok(mail.imaps[0].stores.some((line) => line.endsWith("UID STORE 101,102 +FLAGS (\\Flagged)")));
  assert.ok(mail.imaps[0].stores.some((line) => line.endsWith("UID STORE 101,102 -X-GM-LABELS (\\Inbox)")));
  mail.close();
});

test("draft appends to drafts", async () => {
  const mail = harness();
  const drafted = await mail.text("gmail_draft", { to: "bob@example.com", subject: "Hi", body: "Body text" });
  assert.deepEqual(drafted, { drafted: true });
  const fake = mail.imaps[0];
  assert.ok(fake.lines.some((line) => line.includes('APPEND "[Gmail]/Drafts" (\\Draft \\Seen) {')));
  const raw = Buffer.from(fake.literals[0], "latin1").toString("utf8");
  assert.match(raw, /^From: user@example\.com\r\nTo: bob@example\.com\r\n/);
  assert.ok(raw.includes("Subject: =?UTF-8?B?SGk=?="));
  assert.ok(raw.includes(Buffer.from("Body text").toString("base64")));
  mail.close();
});

test("send runs the SMTP dialogue and threads the reply", async () => {
  const mail = harness();
  const sent = await mail.text("gmail_send", {
    to: "bob@example.com, Carol <carol@example.com>",
    cc: "dave@example.com",
    subject: "Re: Hello there",
    body: "Thanks.",
    replyToId: "101",
  });
  assert.deepEqual(sent, { sent: true });

  const smtp = mail.smtps[0];
  assert.deepEqual(smtp.lines.slice(0, 6), [
    "EHLO hato",
    `AUTH PLAIN ${Buffer.from("\0user@example.com\0secret-app-password").toString("base64")}`,
    "MAIL FROM:<user@example.com>",
    "RCPT TO:<bob@example.com>",
    "RCPT TO:<carol@example.com>",
    "RCPT TO:<dave@example.com>",
  ]);
  assert.ok(smtp.message.startsWith("From: user@example.com\r\nTo: bob@example.com, Carol <carol@example.com>\r\n"));
  assert.ok(smtp.message.includes("Cc: dave@example.com"));
  assert.ok(smtp.message.includes("Subject: =?UTF-8?B?UmU6IEhlbGxvIHRoZXJl?="));
  assert.ok(smtp.message.includes("In-Reply-To: <original@hato.local>"));
  assert.ok(smtp.message.includes("References: <root@hato.local> <original@hato.local>"));
  assert.ok(smtp.message.includes(Buffer.from("Thanks.").toString("base64")));
  mail.close();
});

test("the password never appears in an error", async () => {
  const mail = harness({ reject: true });
  await assert.rejects(
    () => mail.text("gmail_search", { query: "from:bob" }),
    (error: Error) => {
      assert.match(error.message, /Gmail refused LOGIN/);
      assert.ok(!error.message.includes("secret-app-password"));
      return true;
    },
  );
  assert.equal(mail.imaps[0].logins, 1);
  mail.close();
});