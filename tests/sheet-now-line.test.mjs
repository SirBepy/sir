// asserts: src/views/sessions/chat-dashboard/sheet-now-line.ts, src/views/sessions/session-thinking-bar.ts
// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";

const { SheetNowLine, idleText } = await import("../src/views/sessions/chat-dashboard/sheet-now-line.ts");
const { thinkingBarHtml, wireThinkingBar, initThinkingBar, updateThinkingBar } = await import("../src/views/sessions/session-thinking-bar.ts");

function mount() {
  document.body.innerHTML = `<div class="pane"><div class="home"></div><div class="cs-now"></div></div>`;
  const pane = document.querySelector(".pane");
  const home = pane.querySelector(".home");
  const host = pane.querySelector(".cs-now");
  home.innerHTML = thinkingBarHtml();
  const bar = home.querySelector(".session-thinking");
  const sendHome = vi.fn(() => home.appendChild(bar));
  let shut = null;
  const whenShut = vi.fn((fn) => { shut = fn; return () => { shut = null; }; });
  const line = new SheetNowLine({ host, bar, sendHome, whenShut });
  return { pane, home, host, bar, line, sendHome, finishExit: () => shut?.() };
}

describe("SheetNowLine", () => {
  it("moves the very same bar node into the sheet's foot on open and keeps it there through the exit", () => {
    const { home, host, bar, line, sendHome, finishExit } = mount();
    line.setOpen(true);
    expect(bar.parentElement).toBe(host);
    expect(line.holding).toBe(true);
    line.setOpen(false);
    // The exit animation is still running: the row must not vanish out of the closing sheet.
    expect(bar.parentElement).toBe(host);
    expect(sendHome).not.toHaveBeenCalled();
    finishExit();
    expect(sendHome).toHaveBeenCalledTimes(1);
    expect(bar.parentElement).toBe(home);
    expect(line.holding).toBe(false);
  });

  it("a reopen during the exit cancels the trip home", () => {
    const { host, bar, line, sendHome, finishExit } = mount();
    line.setOpen(true);
    line.setOpen(false);
    line.setOpen(true);
    finishExit();
    expect(sendHome).not.toHaveBeenCalled();
    expect(bar.parentElement).toBe(host);
  });

  it("names Stop in the sheet and restores the shared title on release", () => {
    const { bar, line } = mount();
    const btn = bar.querySelector(".thinking-pause-btn");
    line.setOpen(true);
    expect(btn.getAttribute("title")).toBe("Stop");
    line.release();
    expect(btn.getAttribute("title")).toBe("Stop turn");
  });

  it("dispose sends the bar home at once and removes the idle row", () => {
    const { home, host, bar, line } = mount();
    line.setOpen(true);
    line.dispose();
    expect(bar.parentElement).toBe(home);
    expect(host.querySelector(".cs-idle")).toBeNull();
  });

  it("the resting row reads the idle time", () => {
    const { host, line } = mount();
    expect(host.querySelector(".cs-idle-text").textContent).toBe("Idle");
    line.setIdleAt(Date.UTC(2026, 11, 11, 12, 0));
    expect(host.querySelector(".cs-idle-text").textContent).toBe(idleText(Date.UTC(2026, 11, 11, 12, 0)));
    expect(host.querySelector(".cs-idle-text").textContent).toMatch(/^Idle since /);
  });

  it("a glyph that cannot be read yet puts the light out instead of keeping the last call's glyph", async () => {
    const { setLight } = await import("../src/views/sessions/chat-dashboard/status-icon.ts");
    const { bar, line } = mount();
    const icon = bar.querySelector(".thinking-icon");
    icon.hidden = false;
    setLight(icon, "x");
    // jsdom applies no icon font, so the new call's glyph reads as a miss.
    line.setOpen(true);
    expect(icon.querySelector(":scope > .cs-light").dataset.g).toBe("");
  });

  it("a click on the line inside the sheet never opens the detail block", () => {
    const { pane, host, bar, line } = mount();
    initThinkingBar(pane);
    wireThinkingBar(pane, () => {});
    line.setOpen(true);
    const main = bar.querySelector(".thinking-main");
    main.disabled = false;
    main.click();
    expect(bar.classList.contains("is-open")).toBe(false);
    expect(host.contains(bar)).toBe(true);
    updateThinkingBar();
  });
});
