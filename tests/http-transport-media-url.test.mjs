// asserts: src/shared/http-transport.ts
import { describe, it, expect, beforeEach, vi } from "vitest";

// A local video on the phone: `media_url` asks the daemon (open_media) to check the path and answers
// with an absolute, token-carrying streaming URL, because a <video src> sets no Authorization header
// and may sit in a frame whose base is not the page's.

const { HttpTransport, isReadOnlyMethod } = await import("../src/shared/http-transport.ts");

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ id: "m1", mime: "video/mp4" }) }));
  globalThis.fetch = fetchMock;
  const store = new Map([["rc_token", "tok en"]]);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.location = { protocol: "https:", host: "pc.tail.ts.net", origin: "https://pc.tail.ts.net" };
  globalThis.window = {};
});

describe("HttpTransport media_url", () => {
  it("asks open_media with the chat's id and returns the absolute streaming URL with the token", async () => {
    const url = await new HttpTransport().call("media_url", { path: "C:/clips/a.mp4", sessionId: "chat-1" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      method: "open_media",
      params: { path: "C:/clips/a.mp4", session_id: "chat-1" },
    });
    expect(url).toBe("https://pc.tail.ts.net/api/media/m1?token=tok%20en");
  });

  it("sends a null session when the caller has none", async () => {
    await new HttpTransport().call("media_url", { path: "C:/clips/a.mp4", sessionId: null });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).params.session_id).toBeNull();
  });

  it("open_media only reads, so a dropped link may retry it", () => {
    expect(isReadOnlyMethod("open_media")).toBe(true);
  });
});
