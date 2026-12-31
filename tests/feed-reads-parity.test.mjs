// asserts: src/shared/http-transport.ts, src/views/sessions/chat-dashboard/reminder-source.ts, src/views/sessions/chat-dashboard/feed-draft-card.ts, src/shared/chat/chat-draft-card.ts
// Feed contract round 7: the Mac and the desktop draw the same Feed. Every daemon call that fills a Feed (or clears a card in
// it) either reaches the host of a mirrored chat (a PM row in src-tauri/src/daemon/remote_transport_table.rs, with the chat's
// `session_id` sent so machines/forward.rs can route it) or is listed here with the reason it is per-machine on purpose.
// A new Feed call that is in neither place fails this file, so a Feed read can no longer be added without a parity decision
// (2026-12-15: the Mac showed two draft cards and a different Doing/Queued count than the desktop).
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

/** `{ method: "P" | "PM" | "M" }` from the Rust table: a row is `("name", MASK),`. */
function tableRows() {
  const rows = {};
  for (const m of read("src-tauri/src/daemon/remote_transport_table.rs").matchAll(/^\s*\("([a-z_0-9]+)",\s*(PM|P|M)\),/gm)) rows[m[1]] = m[2];
  return rows;
}

/** Every Feed-filling daemon call, with where it is answered. `PM` = reaches the host of a mirrored chat. */
const PM = "PM";
const NO_ROW = "no row";
const CLASSES = {
  // The Feed's own reads and writes.
  answers_state: [PM],
  feed_mark: [PM],
  feed_context: [PM],
  load_dashboard_digest: [PM],
  list_done_history: [PM],
  list_pending_prompts: [PM],
  respond_tiny_question: [PM],
  // An option pressed on another chat's question card (tiny-source.ts `sendPick`): the question card's own answer call.
  respond_question: [PM],
  // Allow or Deny pressed on another project's permission card in the Feed (tiny-source.ts `answerPermission`): the same call the
  // permission modal makes, with the chat's `session_id` as the answer target.
  respond_permission: [PM],
  // A masked-entry card answered in place on the Jarvis Feed (tiny-source.ts `answerSecret`). NEVER a PM row: a stolen phone token
  // must not plant a credential, so the table gives it a machine-only `M` row (a visiting sub's home desktop forwarding to the
  // host) and a phone has none. The phone's Feed card draws no input (feed-yesno.ts `isRemote()`), so it never calls this.
  respond_secret: ["M", "a secret is typed on the desktop only; the row is machine-only (home to host), and the phone's card says to enter it on the desktop"],
  send_message: [PM],
  cancel_turn: [PM],
  context_status: [PM],
  get_sub_brief: [PM],
  list_chat_questions: [PM],
  list_session_images: [PM],
  list_previews: [PM],
  get_preview: [PM],
  // Round 7: the draft cards and the reminder cards live in the HOST's stores.
  list_message_drafts: [PM],
  set_draft_body: [PM],
  set_draft_version: [PM],
  set_draft_state: [PM],
  reminders_list: [PM],
  reminder_done: [PM],
  reminder_snooze: [PM],
  reminder_undo: [PM],
  // Per-machine on purpose. Each reason is the one written beside the row (or the missing row) in the table.
  picks_state: ["P", "the autopilot picks are this machine's own list; the card shows none for a mirrored chat"],
  picks_review: ["P", "Joe's agree or overrule writes this machine's decisions log, which a peer must not speak into"],
  chat_quick_view: ["P", "reads this PC's PLAN.md, decisions log and memory folder, which a mirrored chat's host holds on its own disk"],
  dashboard_gallery_image: ["P", "an id naming a file is read only through the phone's own path; a peer reads a sub's image via sub_gallery_image"],
  set_feed_kind: ["P", "a Feed placement is this daemon's own setting (all projects or one project); a peer has no phone UI here, and the phone's write is one entry, never a path or a command"],
  arm_draft_send: ["P", "arming a draft's send-after-check writes this machine's own armed mark, and the Send itself is per-machine (see send_message_draft)"],
  send_message_draft: ["P", "a draft Send posts as Joe with his own broker tokens, so a paired machine never does it for a chat it mirrors (the mirror shows Copy)"],
  rodge_drafts_list: [NO_ROW, "read with THIS machine's own rodge sign-in and names no chat, so there is nothing to forward; both machines read the one rodge source"],
  render_preview_doc: [NO_ROW, "renders html the page already holds, locally; the page itself came from get_preview on the host"],
  push_preview: [NO_ROW, "writes a preview on this machine's own disk, never on a mirrored chat's host"],
  // The Jarvis Projects card's chips and its todos panel (jarvis-facts.ts, projects-card-pops.ts).
  list_ai_backlog: [PM],
  dashboard_snapshot: ["P", "the Jarvis Projects card reads each project's git and todo figures from this PC's own folders, in a desktop window only; a peer never reads this machine's folders by path"],
  dashboard_card_refresh: ["P", "the project page's chat-made cards rerun a card's stored config by id on this PC (custom-cards-card.ts), the same as its refresh on the desktop; a peer never runs this machine's card commands"],
  attention_queue: ["P", "the Jarvis Feed's every-project asks are this machine's own queue (jarvis-source.ts): Joe's phone reads it, since Jarvis is its home, but a peer never reads another machine's whole list"],
  open_group_in_vscode: [NO_ROW, "a Tauri command that opens VS Code on this PC's own folders from the Projects card's menu; a phone or a peer has nothing to open it on"],
};

/** The Feed's source: the dashboard views, the shared dashboard model and the chat's own draft card. */
function feedSources() {
  const files = [];
  for (const dir of ["src/views/sessions/chat-dashboard", "src/shared/chat/dashboard"]) {
    // Recursive: a Feed call made from a subfolder is as much a Feed call as one beside the view.
    for (const f of readdirSync(join(root, dir), { recursive: true })) if (String(f).endsWith(".ts")) files.push(`${dir}/${String(f).replaceAll("\\", "/")}`);
  }
  files.push("src/shared/chat/chat-draft-card.ts");
  return files;
}

describe("the Feed reads the same things on every machine", () => {
  it("every daemon call the Feed makes is a PM row or a named per-machine case", () => {
    const rows = tableRows();
    const called = new Set();
    for (const f of feedSources()) {
      for (const m of read(f).matchAll(/invoke(?:<[^()]*?>)?\(\s*"([a-z_0-9]+)"/g)) called.add(m[1]);
    }
    // The reminder source passes the method name as a variable.
    for (const m of ["reminder_done", "reminder_snooze", "reminder_undo"]) called.add(m);
    expect(called.size).toBeGreaterThan(20);

    const undecided = [...called].filter((m) => !(m in CLASSES));
    expect(undecided, "a Feed call with no parity decision: make it a PM row, or list it in CLASSES with a reason").toEqual([]);

    for (const method of called) {
      const [want, reason] = CLASSES[method];
      if (want === PM) {
        expect(rows[method], `${method} must be a PM row`).toBe("PM");
      } else if (want === NO_ROW) {
        expect(rows[method], `${method} must have no row`).toBeUndefined();
        expect(reason, method).toBeTruthy();
      } else {
        expect(rows[method], `${method} must be a phone-only row`).toBe(want);
        expect(reason, method).toBeTruthy();
      }
    }
  });

  it("every per-machine case has its reason written in the table's comments", () => {
    const lines = read("src-tauri/src/daemon/remote_transport_table.rs").split("\n");
    for (const [method, [want]] of Object.entries(CLASSES)) {
      if (want === PM) continue;
      const row = lines.findIndex((l) => new RegExp(`^\\s*\\("${method}",`).test(l));
      if (want === NO_ROW) {
        expect(row, `${method} has a row`).toBe(-1);
        expect(lines.some((l) => l.trim().startsWith("//") && l.includes(method)), `${method}: no comment names why it has no row`).toBe(true);
      } else {
        expect(lines[row - 1].trim().startsWith("//"), `${method}: the row needs a rationale comment above it`).toBe(true);
      }
    }
  });
});

describe("a Feed write carries the chat's id so the call can reach the host", () => {
  async function sentBy(cmd, args) {
    const { HttpTransport } = await import("../src/shared/http-transport.ts");
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ result: {} }), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
      await new HttpTransport().call(cmd, args);
    } finally {
      globalThis.fetch = realFetch;
    }
    return sent;
  }

  it("the phone sends session_id with Done, Snooze, undo and the three draft edits", async () => {
    const cases = [
      ["reminders_list", { sessionId: "chat-1" }],
      ["reminder_done", { id: "rem-1", sessionId: "chat-1" }],
      ["reminder_snooze", { id: "rem-1", minutes: 60, sessionId: "chat-1" }],
      ["reminder_undo", { id: "rem-1", sessionId: "chat-1" }],
      ["set_draft_body", { sessionId: "chat-1", id: "d1", recipient: "", body: "x" }],
      ["set_draft_version", { sessionId: "chat-1", id: "d1", recipient: "", n: 2 }],
      ["set_draft_state", { sessionId: "chat-1", id: "d1", next: "archived" }],
    ];
    for (const [cmd, args] of cases) {
      const sent = await sentBy(cmd, args);
      expect(sent[0]?.params?.session_id, cmd).toBe("chat-1");
    }
    // The daemon's set_draft_state reads `state`, so the page's `next` must arrive under that name.
    expect((await sentBy("set_draft_state", { sessionId: "chat-1", id: "d1", next: "archived" }))[0].params.state).toBe("archived");
  });

  it("the desktop's calls name the chat: every set_draft_* invoke and the reminder calls", () => {
    for (const f of ["src/views/sessions/chat-dashboard/feed-draft-card.ts", "src/shared/chat/chat-draft-card.ts"]) {
      const calls = [...read(f).matchAll(/invoke\("(set_draft_\w+)",\s*\{([^}]*)\}/g)];
      expect(calls.length, f).toBeGreaterThan(0);
      for (const [, name, args] of calls) expect(args, `${f} ${name}`).toMatch(/sessionId/);
    }
    // The reminder source sends its chat beside the id (reminder-source.ts `call`).
    expect(read("src/views/sessions/chat-dashboard/reminder-source.ts")).toMatch(/invoke<ReminderReply>\(method,\s*\{\s*id,\s*sessionId:\s*chat\s*\}/);
    // And the Tauri wrappers hand it on to the daemon.
    const ipc = read("src-tauri/src/ipc/reminders.rs");
    for (const m of ["reminder_done", "reminder_snooze", "reminder_undo"]) {
      expect(ipc, m).toMatch(new RegExp(`call\\("${m}",\\s*json!\\(\\{[^}]*"session_id"`));
    }
  });
});
