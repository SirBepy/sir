// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/feed-kind-marks.ts
// asserts: src/views/sessions/chat-dashboard/feed-stop.ts
// asserts: src/views/sessions/chat-dashboard/feed-kind-write.ts
// asserts: src/views/sessions/chat-dashboard/feed-menu.ts
// asserts: src/shared/toast.ts

// The Feed kind icons round (docs/design/feed-kind-icons/decisions.md): one table for every kind's icon, name, meaning and example,
// the per-project placement that beats the all-projects one (old stored shapes still load), the two "stop showing cards like
// this" menu items and the toast Undo that puts the choice back.

import { describe, it, expect, vi, beforeEach } from "vitest";

let remote = true;
const invokeMock = vi.fn(async () => ({}));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
vi.mock("../src/shared/transport.ts", async (importOriginal) => ({ ...(await importOriginal()), isRemote: () => remote }));
vi.mock("../src/shared/settings-update.ts", () => ({
  updateSettings: async (fn) => { const { getSettings, setSettings } = await import("../src/shared/state.ts"); setSettings(fn(getSettings())); },
}));

const { KIND_MARKS, markOf, MARK_OF_CONTRACT, STOP_COPY, tipAttrs } = await import("../src/shared/chat/dashboard/feed-kind-marks.ts");
const { TOPIC_KINDS } = await import("../src/shared/chat/dashboard/topic-kind.ts");
const { FEED_KINDS, LOCKED, choicesOf, placement, FEED_KIND_LABELS } = await import("../src/shared/chat/dashboard/feed-contract.ts");
const { applyWrite, writeFeedKind, INHERIT } = await import("../src/views/sessions/chat-dashboard/feed-kind-write.ts");
const { stoppableKind, stopKindFor, stopShowing } = await import("../src/views/sessions/chat-dashboard/feed-stop.ts");
const { feedMenuItems } = await import("../src/views/sessions/chat-dashboard/feed-menu.ts");
const { showToast } = await import("../src/shared/toast.ts");
const { getSettings, setSettings } = await import("../src/shared/state.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  remote = true;
  invokeMock.mockClear();
  document.body.innerHTML = `<div id="toastStack" class="toast-stack"></div>`;
  setSettings({ feed_kinds: {}, projects: [{ id: "p1", name: "Alpha" }, { id: "p2", name: "Beta", feed_kinds: { report: "hidden" } }] });
});

describe("the kind marks table", () => {
  it("has an icon, a name and a meaning for every drawn kind, and no em dash in any word", () => {
    for (const k of TOPIC_KINDS) {
      const m = KIND_MARKS[k];
      expect(m, k).toBeTruthy();
      expect(m.icon, k).toMatch(/^ph-[a-z-]+$/);
      expect(m.word.length, k).toBeGreaterThan(2);
      expect(m.meaning.length, k).toBeGreaterThan(10);
      expect(`${m.word} ${m.meaning} ${m.example ?? ""}`, k).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("gives every kind its own icon, the yes/no question and the question being the one shared pair", () => {
    const byIcon = new Map();
    for (const k of TOPIC_KINDS) byIcon.set(KIND_MARKS[k].icon, [...(byIcon.get(KIND_MARKS[k].icon) ?? []), k]);
    const shared = [...byIcon.values()].filter((ks) => ks.length > 1);
    expect(shared).toEqual([["yes_no", "question"]]);
  });

  it("falls back to the quiet note for a kind a stored card carries that this build does not know", () => {
    expect(markOf("nonsense")).toBe(KIND_MARKS.note);
  });

  it("maps every contract kind to a drawn kind and names a stop for every kind Joe may place", () => {
    for (const k of FEED_KINDS) {
      expect(TOPIC_KINDS, k).toContain(MARK_OF_CONTRACT[k]);
      expect(Boolean(STOP_COPY[k]), k).toBe(!LOCKED.has(k));
    }
  });

  it("writes the tooltip as data attributes, escaped, with the example only when there is one", () => {
    const esc = (s) => s.replace(/"/g, "&quot;");
    expect(tipAttrs("release", esc)).toContain('data-tip-example="Released 0.2.176"');
    expect(tipAttrs("finished", esc)).not.toContain("data-tip-example");
    expect(tipAttrs("finish_notes", esc)).toContain('data-tip-name="A chat finished with notes"');
  });
});

describe("a project's own choice beats the all-projects one", () => {
  it("reads the project's entry first, then the all-projects entry, then the default", () => {
    expect(placement("report", { report: "history" }, { report: "feed" })).toBe("feed");
    expect(placement("report", { report: "history" }, {})).toBe("history");
    expect(placement("report", {}, {})).toBe("feed");
    expect(placement("finish_notes", {}, { finish_notes: "feed" })).toBe("feed");
  });

  it("loads an old stored shape: no project map, an array, a null or an odd value all fall back to the all-projects map", () => {
    for (const odd of [undefined, null, [], "history", 3, { report: "nonsense" }, { report: null }, { constructor: "feed" }]) {
      expect(placement("report", { report: "history" }, odd), JSON.stringify(odd)).toBe("history");
    }
  });

  it("never lets a project's entry move a locked kind or give a kind a place it has no choice of", () => {
    expect(placement("question", {}, { question: "hidden" })).toBe("feed");
    expect(placement("sub_clean", {}, { sub_clean: "feed" })).toBe("history");
    expect(choicesOf("sub_clean")).toEqual(["history", "hidden"]);
  });
});

describe("applyWrite", () => {
  const base = { feed_kinds: { page: "history" }, projects: [{ id: "p1", name: "Alpha" }, { id: "p2", name: "Beta", feed_kinds: { report: "hidden" } }] };

  it("writes the all-projects map, keeping what was there, and never changes its input", () => {
    const next = applyWrite(base, "report", "history", null);
    expect(next.feed_kinds).toEqual({ page: "history", report: "history" });
    expect(base.feed_kinds).toEqual({ page: "history" });
  });

  it("writes one project's own map and leaves the others alone", () => {
    const next = applyWrite(base, "report", "history", "p1");
    expect(next.projects.find((p) => p.id === "p1").feed_kinds).toEqual({ report: "history" });
    expect(next.projects.find((p) => p.id === "p2").feed_kinds).toEqual({ report: "hidden" });
    expect(next.feed_kinds).toEqual({ page: "history" });
  });

  it("clears a project's entry with inherit, and leaves a project the settings do not list alone", () => {
    expect(applyWrite(base, "report", INHERIT, "p2").projects.find((p) => p.id === "p2").feed_kinds).toEqual({});
    expect(applyWrite(base, "report", "history", "ghost")).toEqual(base);
  });
});

describe("writeFeedKind", () => {
  it("on the phone sends one set_feed_kind with the project riding on the value, and keeps the page's own copy in step", async () => {
    await writeFeedKind("report", "history", "p1");
    expect(invokeMock).toHaveBeenCalledWith("set_feed_kind", { kind: "report", value: "history@p1" });
    expect(getSettings().projects.find((p) => p.id === "p1").feed_kinds).toEqual({ report: "history" });
    await writeFeedKind("report", INHERIT, "p1");
    expect(invokeMock).toHaveBeenLastCalledWith("set_feed_kind", { kind: "report", value: "inherit@p1" });
    expect(getSettings().projects.find((p) => p.id === "p1").feed_kinds).toEqual({});
    await writeFeedKind("page", "hidden", null);
    expect(invokeMock).toHaveBeenLastCalledWith("set_feed_kind", { kind: "page", value: "hidden" });
    expect(getSettings().feed_kinds).toEqual({ page: "hidden" });
  });

  it("on the desktop saves through the settings update and makes no daemon call of its own", async () => {
    remote = false;
    await writeFeedKind("report", "history", "p1");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(getSettings().projects.find((p) => p.id === "p1").feed_kinds).toEqual({ report: "history" });
  });
});

describe("the card menu's stop items", () => {
  const row = { live: true, pinned: false, muted: false, kind: "report" };

  it("offers both items under their own hairline when the card has a project, in front of Dismiss", () => {
    const items = feedMenuItems({ ...row, live: false }, { noun: "finished-with-notes", here: true });
    expect(items.map((i) => i.id)).toEqual(["reply", "pin", "mute", "stop-all", "stop-here", "dismiss"]);
    expect(items.find((i) => i.id === "stop-all")).toMatchObject({ label: "Stop showing finished-with-notes cards in every project", apart: true });
    expect(items.find((i) => i.id === "stop-here").label).toBe("Stop showing them in this project only");
  });

  it("offers only the all-projects item for a chat with no project, and none for a kind Joe may not stop", () => {
    expect(feedMenuItems(row, { noun: "x", here: false }).map((i) => i.id)).toEqual(["reply", "pin", "mute", "stop-all"]);
    expect(feedMenuItems(row, null).map((i) => i.id)).toEqual(["reply", "pin", "mute"]);
    expect(feedMenuItems(row).map((i) => i.id)).toEqual(["reply", "pin", "mute"]);
  });

  it("stops only a kind Joe may place: a question, a problem and a stored legacy card have no stop", () => {
    expect(stoppableKind({ kind: "report", tone: "success" })).toBe("report");
    expect(stoppableKind({ kind: "other", tone: "border", feedKind: "finish_notes" })).toBe("finish_notes");
    expect(stoppableKind({ kind: "other", tone: "primary", asks: true })).toBeNull();
    expect(stoppableKind({ kind: "blocker", tone: "danger" })).toBeNull();
    expect(stoppableKind({ kind: "report", tone: "success", sources: [{}] })).toBeNull();
    expect(stopKindFor({ kind: "report", tone: "success" }, "p1")).toEqual({ noun: "finished-work", here: true });
    expect(stopKindFor({ kind: "report", tone: "success" }, null)).toEqual({ noun: "finished-work", here: false });
  });
});

describe("stopShowing", () => {
  const report = { kind: "report", tone: "success" };
  const toastText = () => document.querySelector(".toast .toast-msg")?.textContent;
  const undo = () => document.querySelector(".toast .toast-act");

  it("sends the kind to History for every project and says so with an Undo that puts back the place it sat in", async () => {
    await stopShowing(report, "all", "p1");
    expect(invokeMock).toHaveBeenCalledWith("set_feed_kind", { kind: "report", value: "history" });
    expect(toastText()).toBe("Cards for finished work a chat reports now go to History, in every project. Change it in Settings > Feed.");
    expect(undo()?.textContent).toBe("Undo");
    undo().click();
    await flush();
    expect(invokeMock).toHaveBeenLastCalledWith("set_feed_kind", { kind: "report", value: "feed" });
    expect(getSettings().feed_kinds).toEqual({ report: "feed" });
  });

  it("sends the kind to History for the card's project only, and its Undo clears that project's entry", async () => {
    await stopShowing(report, "here", "p1");
    expect(invokeMock).toHaveBeenCalledWith("set_feed_kind", { kind: "report", value: "history@p1" });
    expect(toastText()).toContain("in this project");
    undo().click();
    await flush();
    expect(invokeMock).toHaveBeenLastCalledWith("set_feed_kind", { kind: "report", value: "inherit@p1" });
    expect(getSettings().projects.find((p) => p.id === "p1").feed_kinds).toEqual({});
  });

  it("puts back a project's own earlier choice rather than clearing it", async () => {
    await stopShowing(report, "here", "p2");
    undo().click();
    await flush();
    expect(invokeMock).toHaveBeenLastCalledWith("set_feed_kind", { kind: "report", value: "hidden@p2" });
  });

  it("does nothing for a project scope with no project, and for a kind Joe may not stop", async () => {
    await stopShowing(report, "here", null);
    await stopShowing({ kind: "other", tone: "primary", asks: true }, "all", "p1");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(document.querySelector(".toast")).toBeNull();
  });
});

describe("a toast with a named action", () => {
  it("runs the action and closes the toast when the button is pressed, and never from the close button", () => {
    const run = vi.fn();
    showToast("Moved.", { action: { label: "Undo", onClick: run }, ttlMs: 60_000 });
    document.querySelector(".toast .toast-close").click();
    expect(run).not.toHaveBeenCalled();
    showToast("Moved again.", { action: { label: "Undo", onClick: run }, ttlMs: 60_000 });
    const acts = document.querySelectorAll(".toast .toast-act");
    acts[acts.length - 1].click();
    expect(run).toHaveBeenCalledTimes(1);
    expect([...document.querySelectorAll(".toast")].some((t) => t.classList.contains("leaving"))).toBe(true);
  });

  it("draws no button when it has no action", () => {
    showToast("Plain.");
    expect(document.querySelector(".toast .toast-act")).toBeNull();
  });
});

describe("the page's labels", () => {
  it("names every kind in plain words, so each Settings row and its tooltip agree", () => {
    for (const k of FEED_KINDS) expect(FEED_KIND_LABELS[k], k).toBeTruthy();
  });
});
