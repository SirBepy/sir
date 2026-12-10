// @vitest-environment jsdom
// asserts: src/views/sessions/drafts-editor.ts
//
// pc-1931 item 11: an edit whose save failed was dropped by a tab or version
// switch, because the redraw reads the store. The switch now waits for the
// save and stays put (edit still on screen) when it did not land.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: (...a) => toastMock(...a) }));

const { DraftsEditor } = await import("../src/views/sessions/drafts-editor.ts");

const version = (n, body) => ({ n, body, author: "user", note: "", created_at: "2026-09-01T00:00:00Z" });
const draft = () => ({
  id: "d1",
  topic: "Ship it",
  brief: "",
  receipts: [],
  variants: [
    { recipient: "bruno", handle_n: 1, current: 2, versions: [version(1, "old"), version(2, "original")] },
    { recipient: "ana", handle_n: 2, current: 1, versions: [version(1, "for ana")] },
  ],
  state: "needs-you",
  origin_session_id: "s1",
  origin_label: "repo",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
  seen_by_origin: false,
});

const settle = () => new Promise((r) => setTimeout(r, 0));

function mount() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const editor = new DraftsEditor(root, draft(), { sessionId: "s1", onBack: () => {}, onChanged: () => {} });
  invokeMock.mockReset();
  toastMock.mockReset();
  return { root, editor };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("DraftsEditor - a failed save blocks the switch that would drop the edit", () => {
  it("keeps the edit and the tab when the save fails, then switches once it lands", async () => {
    const { root } = mount();
    root.querySelector(".dr-body").textContent = "my edit";
    invokeMock.mockRejectedValueOnce(new Error("daemon unreachable"));

    root.querySelector('[data-recipient="ana"]').click();
    await settle();

    expect(root.querySelector(".dr-body").textContent).toBe("my edit");
    expect(toastMock).toHaveBeenCalledTimes(1);

    invokeMock.mockResolvedValue({});
    root.querySelector('[data-recipient="ana"]').click();
    await settle();
    expect(root.querySelector(".dr-body").textContent.trim()).toBe("for ana");
  });

  it("does not set the version when the save fails", async () => {
    const { root } = mount();
    root.querySelector(".dr-body").textContent = "my edit";
    invokeMock.mockRejectedValue(new Error("daemon unreachable"));

    root.querySelector("[data-versions]").click();
    root.querySelector('[data-version-n="1"]').click();
    await settle();

    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain("set_draft_version");
    expect(root.querySelector(".dr-body").textContent).toBe("my edit");
  });

  it("still sets the version when the save lands", async () => {
    const { root } = mount();
    root.querySelector(".dr-body").textContent = "my edit";
    invokeMock.mockResolvedValue({});

    root.querySelector("[data-versions]").click();
    root.querySelector('[data-version-n="1"]').click();
    await settle();

    const calls = invokeMock.mock.calls.map((c) => c[0]);
    expect(calls.indexOf("set_draft_body")).toBeLessThan(calls.indexOf("set_draft_version"));
  });
});
