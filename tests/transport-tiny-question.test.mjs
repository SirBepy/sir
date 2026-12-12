// asserts: src/shared/http-transport.ts

import { describe, it, expect, beforeEach, vi } from "vitest";

// A tiny yes/no card in the Feed answers through its own RPC (daemon/methods/tiny_question.rs).
// The phone transport must post that method, not respond_question, and hand back the daemon's
// whole `{ok, error?}` so a refusal that names the fix reaches the card.

const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { HttpTransport, REMOTE_TOKEN_KEY } = await import("../src/shared/http-transport.ts");

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: false, error: "no open yes/no question" }) });
  globalThis.fetch = fetchMock;
  const store = new Map([[REMOTE_TOKEN_KEY, "tok"]]);
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.location = { protocol: "https:", host: "pc.tail.ts.net" };
  globalThis.window = {};
  resetTransportForTests();
});

const body = () => JSON.parse(fetchMock.mock.calls[0][1].body);

describe("HttpTransport - respond_tiny_question", () => {
  it("posts the card id, the chat and the answer under its own method name", async () => {
    await new HttpTransport().call("respond_tiny_question", { id: "q-1", sessionId: "chat-1", answer: "yes" });
    expect(body()).toEqual({ method: "respond_tiny_question", params: { request_id: "q-1", session_id: "chat-1", answer: "yes" } });
  });

  it("sends a null chat when the caller names none, and keeps a typed reply as written", async () => {
    await new HttpTransport().call("respond_tiny_question", { id: "q-2", answer: "only after lunch" });
    expect(body()).toEqual({ method: "respond_tiny_question", params: { request_id: "q-2", session_id: null, answer: "only after lunch" } });
  });

  it("returns the daemon's refusal whole instead of reducing it to a bool", async () => {
    const res = await new HttpTransport().call("respond_tiny_question", { id: "gone", answer: "no" });
    expect(res).toEqual({ ok: false, error: "no open yes/no question" });
  });
});
