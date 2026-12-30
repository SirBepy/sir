// @vitest-environment jsdom
// asserts: src/shared/chat/event-store.ts
// asserts: src/views/sessions/sessions-teardown.ts
// asserts: src/views/sessions/transcript-watch.ts
// pc-1931 items 16 and 18: a chat's file-tail listener follows the chat to a new id (a takeover that
// returns a different id), and leaving the Sessions view lets go of a card Chat view's tail.

import { describe, it, expect, beforeEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { makeBus } from "./helpers/chat-events.mjs";

const { invokeMock, detachMock, disposeKeptMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), detachMock: vi.fn(), disposeKeptMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));
vi.mock("../src/views/sessions/chat-dashboard/chat-dashboard.ts", () => ({
  detachChatDashboard: detachMock,
  disposeKeptChatDashboard: disposeKeptMock,
}));

const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { teardownState } = await import("../src/views/sessions/sessions-teardown.ts");

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
  detachMock.mockReset();
  globalThis.window = globalThis.window || {};
  globalThis.window.__TAURI__ = makeBus();
  resetTransportForTests();
});

const tailEvent = (text) => ({
  type: "user_message",
  content: [{ type: "text", text }],
  timestamp: 1,
});

describe("the file-tail listener follows a chat to its new id", () => {
  it("a rename (no entry under the new id yet) hears the new id's tail, and not the old one", async () => {
    const bus = globalThis.window.__TAURI__;
    const from = `sess-from-${Math.random()}`;
    const to = `sess-to-${Math.random()}`;
    await sessionEvents.ensureWatchListener(from);
    const seen = [];
    sessionEvents.subscribe(from, (ev) => seen.push(ev));

    await sessionEvents.swap(from, to);

    // Subscribers carry over with the entry, so the one added under the old id now reads the new id.
    bus.emit(`chat-watch:${to}`, tailEvent("on the new id"));
    expect(seen.map((e) => e.content?.[0]?.text)).toEqual(["on the new id"]);
    bus.emit(`chat-watch:${from}`, tailEvent("on the old id"));
    expect(seen).toHaveLength(1);
  });

  it("a merge into an entry that has no tail listener rebinds the tail to the new id", async () => {
    const bus = globalThis.window.__TAURI__;
    const from = `sess-mfrom-${Math.random()}`;
    const to = `sess-mto-${Math.random()}`;
    await sessionEvents.ensureWatchListener(from);
    const seen = [];
    sessionEvents.subscribe(to, (ev) => seen.push(ev));

    await sessionEvents.swap(from, to);

    bus.emit(`chat-watch:${to}`, tailEvent("merged"));
    expect(seen).toHaveLength(1);
  });

  it("a chat that was not being tailed stays untailed after the move", async () => {
    const bus = globalThis.window.__TAURI__;
    const from = `sess-nfrom-${Math.random()}`;
    const to = `sess-nto-${Math.random()}`;
    sessionEvents.subscribe(from, () => {});
    const listen = vi.spyOn(bus.event, "listen");
    await sessionEvents.swap(from, to);
    expect(listen.mock.calls.some(([ch]) => String(ch).startsWith("chat-watch:"))).toBe(false);
  });
});

describe("leaving the Sessions view", () => {
  it("lets go of the dashboard, so a card's Chat view releases its tail", () => {
    disposeKeptMock.mockReset();
    teardownState();
    expect(detachMock).toHaveBeenCalledTimes(1);
    // The Jarvis dashboard stays parked: the next mount's pane adopts it, with no queue read (pc-2094).
    expect(disposeKeptMock).not.toHaveBeenCalled();
  });
});
