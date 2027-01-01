// A sub's Brief read that keeps failing is asked again only a few times, never once per redraw.
import { describe, it, expect, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));

const { SubBriefSource } = await import("../src/views/sessions/chat-dashboard/sub-brief-source.ts");

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("SubBriefSource", () => {
  it("stops asking after three failed reads of one sub", async () => {
    invokeMock.mockReset();
    invokeMock.mockRejectedValue(new Error("daemon down"));
    const src = new SubBriefSource(() => {});
    for (let i = 0; i < 10; i++) { src.side("sub-1"); await settle(); }
    expect(invokeMock).toHaveBeenCalledTimes(3);
  });

  it("reads the brief once when it lands", async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({ brief: { task: " t ", goal: "g", done_when: "d" } });
    const src = new SubBriefSource(() => {});
    src.side("sub-2"); await settle();
    expect(src.side("sub-2")).toEqual({ task: "t", goal: "g", doneWhen: "d" });
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
