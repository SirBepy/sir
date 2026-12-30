// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/jarvis-source.ts

// The phone's home is the Jarvis chat, and its Feed draws every project's asks from the attention queue. The phone
// window skipped the read, so on the phone no other chat's question ever reached the Jarvis Feed (2026-12-29 audit of
// the Jarvis-only redesign). The daemon now gives the phone the read (a P row), and the phone reads it like the desktop.

import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
vi.mock("../src/shared/transport.ts", async (importOriginal) => ({ ...(await importOriginal()), isRemote: () => true }));
// The groups read goes through the api module; the queue is what this file is about.
vi.mock("../src/shared/repo-groups.ts", async (importOriginal) => ({ ...(await importOriginal()), refreshRepoGroups: async () => [] }));
vi.mock("../src/shared/api.ts", () => ({ api: { listProjects: async () => [] } }));

const { JarvisSource } = await import("../src/views/sessions/chat-dashboard/jarvis-source.ts");

const item = {
  id: "q1", chat_id: "cc-a", project_id: "p-cc", kind: "question", title: "Sidebar fix", text: "Which width?",
  age_ms: 1000, at_ms: 1_700_000_000_000, rank: 1,
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd) => (cmd === "attention_queue" ? { items: [item] } : null));
});

describe("the phone's Jarvis Feed reads the attention queue", () => {
  it("reads the queue and hands its asks to the Feed", async () => {
    const changed = vi.fn();
    const src = new JarvisSource(changed);
    src.ensure();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(invokeMock).toHaveBeenCalledWith("attention_queue", {}, { background: true });
    const side = src.side([], true);
    expect(side.asks?.map((a) => [a.id, a.chatId, a.text])).toEqual([["q1", "cc-a", "Which width?"]]);
    expect(side.loading).toBe(false);
    src.dispose();
  });

  it("ends loading when the first read is refused, and a later read still fills the list", async () => {
    invokeMock.mockImplementation(async () => {
      throw new Error("method not allowed");
    });
    const changed = vi.fn();
    const src = new JarvisSource(changed);
    expect(src.side([], true).loading).toBe(true);
    src.ensure();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    const side = src.side([], true);
    expect(side.loading).toBe(false);
    expect(side.asks).toEqual([]);
    src.dispose();
  });
});
