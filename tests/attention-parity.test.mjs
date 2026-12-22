// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-model.ts, src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/dashboard/drafts-model.ts, src/shared/chat/dashboard/reminder-model.ts

// Parity with the daemon's attention queue (src-tauri/src/daemon/attention/): the Feed's own derive, fed the chats of
// tests/fixtures/attention-parity.json, must mark exactly the topics the fixture lists as needs-Joe. The Rust test
// (attention/tests.rs) reads the same file and asserts the same list from the daemon's side, so a Feed rule that
// changes without the queue (or the other way round) turns one of the two red.

import { describe, it, expect, beforeEach } from "vitest";
import FIXTURE from "./fixtures/attention-parity.json";
import { userEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { buildTopics } = await import("../src/shared/chat/dashboard/topic-model.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

/** The Feed's needs-Joe topic keys of one fixture chat, derived the way the page derives them. */
function feedNeedsJoe(chat) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  for (const card of chat.cards) r.handleEvent(subCardEvent(card));
  const subs = chat.subs.map((s) => ({
    id: s.id, name: s.name, closing: false, model: "m", effort: "high", progress: "", startedAt: null, ring: { kind: "none" },
    kind: s.finished ? "finished" : s.active ? "working" : "stopped",
    finishedAt: s.finished ? s.idle_since_ms : null,
    idleSince: s.idle_since_ms,
  }));
  // The daemon lists a fired and a done reminder, never a pending one.
  const reminders = { items: chat.reminders.filter((x) => x.state === "fired" || x.state === "done") };
  const input = {
    messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, subs, now: FIXTURE.now_ms, sessionId: chat.id,
    draftStore: { drafts: chat.drafts, ids: [], sessionId: chat.id }, reminders, joinDraftNotes: false,
  };
  const lastJoe = r.messages.map((m) => m.kind === "user").lastIndexOf(true);
  const marks = { dismissed: new Set(chat.marks.dismissed ?? []), restored: new Set() };
  const { feed } = buildTopics(feedCandidates({ input, lastJoe }), marks);
  // A reminder only informs, so the Feed fades it once read and never counts it as `needsJoe`; plan.md section 3 still ranks
  // it last in the queue while it stands, so the queue holds every standing reminder card too.
  return feed.filter((c) => c.needsJoe || c.topicKind === "reminder").map((c) => c.key).sort();
}

describe("the daemon's attention queue and the Feed name the same needs-Joe topics", () => {
  for (const chat of FIXTURE.chats) {
    it(`chat ${chat.id}`, () => {
      expect(feedNeedsJoe(chat)).toEqual([...chat.expected_needs_joe].sort());
    });
  }
});
