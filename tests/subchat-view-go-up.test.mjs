// @vitest-environment jsdom
// asserts: src/views/sessions/subchat-view.ts
// The back arrow goes one level up: a sub to its main chat, but only while that main
// chat is in the list. Opening a missing id draws a "not found" pane with no header,
// so a sub whose main chat is gone goes to Jarvis instead.

import { describe, it, expect, beforeEach, vi } from "vitest";

const openJarvis = vi.fn(async () => {});
vi.mock("../src/views/sessions/open-jarvis.ts", () => ({ openJarvis }));

import { goUp, upTarget } from "../src/views/sessions/subchat-view.ts";
import { state } from "../src/views/sessions/state.ts";

const sub = { session_id: "s1", subchat_of: "main" };

describe("goUp from a sub", () => {
  beforeEach(() => {
    openJarvis.mockClear();
    state.sessions = [];
    state.selectedId = null;
  });

  it("opens the main chat while it is in the list", async () => {
    state.sessions = [{ session_id: "main" }, sub];
    const nav = { open: vi.fn(async () => {}) };
    expect(upTarget(sub)).toBe("main");
    expect(goUp(sub, nav)).toBe(true);
    await vi.waitFor(() => expect(nav.open).toHaveBeenCalledWith("main"));
    expect(openJarvis).not.toHaveBeenCalled();
  });

  it("goes to Jarvis when the main chat is no longer in the list", async () => {
    state.sessions = [sub];
    const nav = { open: vi.fn(async () => {}) };
    expect(upTarget(sub)).toBe("jarvis");
    expect(goUp(sub, nav)).toBe(true);
    await vi.waitFor(() => expect(openJarvis).toHaveBeenCalledTimes(1));
    expect(nav.open).not.toHaveBeenCalled();
  });
});
