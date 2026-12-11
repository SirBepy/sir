// asserts: src/shared/http-transport.ts
// The topic cards' marks (pin, mute, seen, gone, ticked) reach the daemon through the Feed's one
// `feed_mark` row, so a phone and a mirrored chat send them like a dismissal; the old dismiss call
// keeps its three fields' meaning and only gains two nulls.
import { describe, it, expect } from "vitest";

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

describe("feed_mark topic verbs on the phone transport", () => {
  it("sends a Clear all with its reason and undo batch id", async () => {
    const sent = await sentBy("feed_mark", { sessionId: "chat-1", keys: ["a", "b"], state: "gone", reason: "cleared_all", batch: "clear-1" });
    expect(sent).toMatchObject([{ method: "feed_mark", params: { session_id: "chat-1", keys: ["a", "b"], state: "gone", reason: "cleared_all", batch: "clear-1" } }]);
  });

  it("sends the batch undo with no keys", async () => {
    const sent = await sentBy("feed_mark", { sessionId: "chat-1", keys: [], state: "ungone", batch: "clear-1" });
    expect(sent[0].params).toMatchObject({ keys: [], state: "ungone", batch: "clear-1", reason: null });
  });

  it("sends a pin like a dismissal, with the extras null", async () => {
    const sent = await sentBy("feed_mark", { sessionId: "chat-1", keys: ["t"], state: "pinned" });
    expect(sent[0].params).toEqual({ session_id: "chat-1", keys: ["t"], state: "pinned", reason: null, batch: null });
  });
});
