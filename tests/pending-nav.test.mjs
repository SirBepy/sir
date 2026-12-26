// The Chats window drains a navigation that was queued while it was still being
// built (take_pending_nav). Each target the drain understands must land on the
// same navigation its live `navigate-to-*` event performs; anything else is dropped.

import { describe, it, expect, vi } from "vitest";

const { applyPendingNav, landOnJarvis } = await import("../src/boot/pending-nav.ts");

function deps() {
  const calls = [];
  return {
    calls,
    navigateTo: vi.fn(async (view) => { calls.push(`go:${view}`); }),
    focusAccount: vi.fn(async (id) => { calls.push(`focus:${id}`); }),
  };
}

describe("applyPendingNav", () => {
  it("routes dashboard and settings-accounts straight to navigateTo", async () => {
    for (const target of ["dashboard", "settings-accounts"]) {
      const d = deps();
      await applyPendingNav(target, d);
      expect(d.calls, target).toEqual([`go:${target}`]);
      expect(d.focusAccount).not.toHaveBeenCalled();
    }
  });

  it("focuses the account first, then shows the dashboard", async () => {
    const d = deps();
    await applyPendingNav("account:acct-42", d);
    expect(d.calls).toEqual(["focus:acct-42", "go:dashboard"]);
  });

  it("keeps everything after the first colon as the account id", async () => {
    const d = deps();
    await applyPendingNav("account:a:b", d);
    expect(d.focusAccount).toHaveBeenCalledWith("a:b");
  });

  it("drops an unknown target", async () => {
    for (const target of ["history", "account", "Dashboard", "dashboard "]) {
      const d = deps();
      await applyPendingNav(target, d);
      expect(d.calls, target).toEqual([]);
    }
  });

  it("does nothing for an empty drain", async () => {
    for (const nav of [null, undefined, ""]) {
      const d = deps();
      await applyPendingNav(nav, d);
      expect(d.calls, String(nav)).toEqual([]);
    }
  });
});

// Boot lands the Chats window (and the phone) on Jarvis, the home, unless a drain
// opened what was queued for the window: a pending chat always wins.
describe("landOnJarvis", () => {
  function home(taken = () => false) {
    const calls = [];
    return {
      calls,
      paneTaken: vi.fn(taken),
      jarvisId: vi.fn(async () => { calls.push("id"); return "jarvis-1"; }),
      open: vi.fn((id) => { calls.push(`open:${id}`); }),
    };
  }

  it("opens Jarvis when every drain found nothing", async () => {
    const d = home();
    expect(await landOnJarvis([Promise.resolve(false), Promise.resolve(false)], d)).toBe(true);
    expect(d.calls).toEqual(["id", "open:jarvis-1"]);
  });

  it("keeps a pending chat, and never asks for the id", async () => {
    const d = home();
    expect(await landOnJarvis([Promise.resolve(false), Promise.resolve(true)], d)).toBe(false);
    expect(d.calls).toEqual([]);
  });

  it("waits for a slow drain before choosing", async () => {
    const d = home();
    let finish;
    const slow = new Promise((r) => { finish = r; });
    const landing = landOnJarvis([Promise.resolve(false), slow], d);
    await Promise.resolve();
    expect(d.calls).toEqual([]);
    finish(true);
    expect(await landing).toBe(false);
    expect(d.open).not.toHaveBeenCalled();
  });

  it("reads a failed drain as nothing queued", async () => {
    const d = home();
    expect(await landOnJarvis([Promise.reject(new Error("ipc gone"))], d)).toBe(true);
    expect(d.open).toHaveBeenCalledWith("jarvis-1");
  });

  it("stands down when the pane was taken before or while the id loaded", async () => {
    const before = home(() => true);
    expect(await landOnJarvis([], before)).toBe(false);
    expect(before.jarvisId).not.toHaveBeenCalled();

    let checks = 0;
    const during = home(() => ++checks > 1);
    expect(await landOnJarvis([], during)).toBe(false);
    expect(during.calls).toEqual(["id"]);
  });

  it("stays put when Jarvis cannot be spawned", async () => {
    const d = home();
    d.jarvisId.mockRejectedValueOnce(new Error("no default account"));
    expect(await landOnJarvis([], d)).toBe(false);
    expect(d.open).not.toHaveBeenCalled();
  });
});
