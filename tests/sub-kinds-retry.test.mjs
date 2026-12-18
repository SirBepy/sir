// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/sub-kinds.ts

// A sub's brief read that failed or found no brief yet is asked once more by the next `ensure`,
// so a sub spawned a moment before its brief was stored does not keep the guessed kind for good.

import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => {
    const r = invokeMock(...a);
    // The mock hands back "fail" so the rejection is made here, not inside a recorded mock result.
    return r === "fail" ? Promise.reject(new Error("down")) : Promise.resolve(r);
  },
}));

const { SubKinds } = await import("../src/views/sessions/chat-dashboard/sub-kinds.ts");
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => invokeMock.mockReset());

describe("SubKinds retries an empty read once", () => {
  it("a null brief is read again by the next ensure and its kind lands", async () => {
    invokeMock.mockResolvedValueOnce({ brief: null }).mockResolvedValueOnce({ brief: { kind: "fix", task: "x" } });
    const onRead = vi.fn();
    const k = new SubKinds(onRead);
    k.ensure(["a"]);
    await flush();
    expect(k.kinds.has("a")).toBe(false);
    k.ensure(["a"]);
    await flush();
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(k.kinds.get("a")).toBe("fix");
    k.dispose();
  });

  it("a rejected read is retried once, then the guess stands", async () => {
    invokeMock.mockReturnValue("fail");
    const k = new SubKinds(() => {});
    for (let i = 0; i < 4; i++) { k.ensure(["a"]); await flush(); }
    expect(invokeMock).toHaveBeenCalledTimes(2);
    k.dispose();
  });

  it("a rejected read of a sub whose row names its line is asked once more too, so its first message lands", async () => {
    invokeMock.mockReturnValueOnce("fail").mockResolvedValueOnce({ brief: { task: "x", first_message: "Job: x" } });
    const k = new SubKinds(() => {});
    const lined = new Set(["a"]);
    k.ensure(["a"], lined); await flush();
    expect(k.tasks.has("a")).toBe(false);
    k.ensure(["a"], lined); await flush();
    expect(k.messages.get("a")).toBe("Job: x");
    k.dispose();
  });

  it("a lined sub's refused read ({brief:null}, a paired machine) is not asked again", async () => {
    invokeMock.mockResolvedValue({ brief: null });
    const k = new SubKinds(() => {});
    const lined = new Set(["a"]);
    for (let i = 0; i < 3; i++) { k.ensure(["a"], lined); await flush(); }
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(k.tasks.get("a")).toBe("");
    k.dispose();
  });

  it("a read that found a brief is never repeated", async () => {
    invokeMock.mockResolvedValue({ brief: { kind: "fix", task: "x" } });
    const k = new SubKinds(() => {});
    k.ensure(["a"]); await flush(); k.ensure(["a"]); await flush();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    k.dispose();
  });
});
