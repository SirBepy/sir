// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/dashboard-rows.ts, src/shared/chat/dashboard/dashboard-model.ts

// A main chat's turn that speaks with send_message and leaves report_turn_status out is recorded done by the Stop
// hook (stop_verdict::implied_status), which draws no status row. The Feed and the Plan card's Result read a status
// row as a turn's end, so such a turn's report must still end where the next turn starts, or once the chat is idle.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const ASK = "mcp__cc_conductor__ask_user_question";
let seq = 0;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });

function chat() {
  const r = new ChatRenderer(document.body.appendChild(document.createElement("div")));
  const api = {
    joe(text) { r.handleEvent(userEvent(text)); return api; },
    // A sub's finish or another code-built note waking the chat: an is_meta user turn with no author.
    wake(text) { r.handleEvent({ type: "user_message", content: [{ type: "text", text }], is_meta: true, timestamp: 0 }); return api; },
    send(input) { const id = `m${++seq}`; r.handleEvent(toolUseEvent(SEND, input, id)); r.handleEvent(ok(id)); return api; },
    ask(question) { r.handleEvent(toolUseEvent(ASK, { questions: [{ question, options: [{ label: "A" }] }] }, `q${++seq}`)); return api; },
    status(status) { const id = `s${++seq}`; r.handleEvent(toolUseEvent(STATUS, { status }, id)); r.handleEvent(ok(id)); return api; },
    dash(busy) { return deriveDashboard({ messages: r.messages, plans: r.dashPlans, busy }); },
  };
  return api;
}
const stateOf = (d, name) => ([...d.left, ...d.right].find((zone) => zone.id === name) || {}).state || null;
const feed = (d) => stateOf(d, "feed") || { live: [], hidden: [] };
const liveReports = (d) => feed(d).live.filter((row) => row.kind === "report").map((row) => row.verdict);

describe("a report whose turn left out report_turn_status", () => {
  it("is a Feed row once the chat is idle, and waits while it is busy or its state is unknown", () => {
    const c = chat().joe("kickoff").status("done").joe("go on").send({ kind: "report", verdict: "Built", text: "t" });
    expect(liveReports(c.dash(false))).toEqual(["Built"]);
    expect(liveReports(c.dash(true))).toEqual([]);
    expect(liveReports(c.dash(undefined))).toEqual([]);
  });

  it("ends where the next turn starts, so the next turn's report replaces it as its own row", () => {
    const c = chat().joe("kickoff").status("done").joe("go on").send({ kind: "report", verdict: "First", text: "t" })
      .wake("sub x has finished").send({ kind: "report", verdict: "Second", text: "t" });
    expect(liveReports(c.dash(true))).toEqual(["First"]);
    const d = c.dash(false);
    expect(liveReports(d)).toEqual(["Second"]);
    expect(feed(d).hidden.map((row) => [row.verdict, row.reason])).toEqual([["First", "Replaced"]]);
  });

  it("gives the Plan card its Result once the turn ended, but not after a turn that said working", () => {
    const c = chat().joe("kickoff").status("done").joe("go on").send({ kind: "report", verdict: "Built", text: "t" });
    expect(stateOf(c.dash(true), "plan").result).toBeNull();
    expect(stateOf(c.dash(false), "plan").result.card.verdict).toBe("Built");
    const w = chat().joe("kickoff").status("done").joe("go on").send({ kind: "report", verdict: "Half", text: "t" }).status("working");
    expect(stateOf(w.dash(false), "plan").result).toBeNull();
  });

  it("does not end at a question card the chat raised mid-turn", () => {
    const c = chat().joe("kickoff").status("done").joe("go on").send({ kind: "report", verdict: "Half", text: "t" }).ask("Tabs or spaces?");
    expect(liveReports(c.dash(true))).toEqual([]);
    expect(stateOf(c.dash(true), "plan").result).toBeNull();
    c.status("working");
    expect(stateOf(c.dash(false), "plan").result).toBeNull();
  });
});
