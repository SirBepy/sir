// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/dashboard-rows.ts

// pc-2034: a main chat that runs subs ends each turn with report_turn_status("working") (its subs will wake it), and the
// Feed read only a "done", "question" or "waiting" status as the end of a turn. Every report the ZNG main chat sent on
// 2026-12-23 while subs ran (12:11, 12:32, 14:34, 15:14, 16:03) stayed out of the Feed for hours and was then filed as
// "Replaced" by the next report, so Joe never saw it live.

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
let seq = 0;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });

function chat() {
  const r = new ChatRenderer(document.body.appendChild(document.createElement("div")));
  const api = {
    joe(text) { r.handleEvent(userEvent(text)); return api; },
    send(input) { const id = `m${++seq}`; r.handleEvent(toolUseEvent(SEND, input, id)); r.handleEvent(ok(id)); return api; },
    status(status) { const id = `s${++seq}`; r.handleEvent(toolUseEvent(STATUS, { status }, id)); r.handleEvent(ok(id)); return api; },
    dash() { return deriveDashboard({ messages: r.messages, plans: r.dashPlans }); },
  };
  return api;
}
const zonesOf = (c) => { const all = c.dash(); return [...all.left, ...all.right]; };
const zoneOf = (c, name) => zonesOf(c).find((zone) => zone.id === name);
const stateOf = (c, name) => (zoneOf(c, name) || {}).state || null;
const feed = (c) => stateOf(c, "feed") || { live: [], hidden: [] };
const liveReports = (c) => feed(c).live.filter((row) => row.kind === "report").map((row) => row.verdict);

describe("a main chat's report while its subs run", () => {
  it("is a Feed row once the turn that sent it ends with a working status", () => {
    const c = chat().joe("kickoff").status("done").joe("go on")
      .send({ kind: "report", verdict: "Sentry BM, BN closed", text: "BM and BN are resolved." }).status("working");
    expect(liveReports(c)).toEqual(["Sentry BM, BN closed"]);
  });

  it("stands until the next report lands, which files it as Replaced, one row per turn", () => {
    const c = chat().joe("kickoff").status("done").joe("go on")
      .send({ kind: "report", verdict: "Sentry BM, BN closed", text: "t" }).status("working")
      .send({ kind: "report", verdict: "zng-app pushed", text: "t" }).status("done");
    expect(liveReports(c)).toEqual(["zng-app pushed"]);
    expect(feed(c).hidden.map((row) => [row.verdict, row.reason])).toEqual([["Sentry BM, BN closed", "Replaced"]]);
  });

  it("waits while the turn that sent it has not reported its status yet", () => {
    const c = chat().joe("kickoff").status("done").joe("go on").send({ kind: "report", verdict: "Mid-turn", text: "t" });
    expect(liveReports(c)).toEqual([]);
    expect(feed(c).hidden).toEqual([]);
  });

  it("leaves the Plan card's Result to the turn that says done", () => {
    const c = chat().joe("kickoff").status("done").joe("go on")
      .send({ kind: "report", verdict: "Sentry BM, BN closed", text: "t" }).status("working");
    const plan = stateOf(c, "plan");
    expect(plan).not.toBeNull();
    expect(plan.result).toBeNull();
    c.status("done");
    expect(stateOf(c, "plan").result.card.verdict).toBe("Sentry BM, BN closed");
  });
});
