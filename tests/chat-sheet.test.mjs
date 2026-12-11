// asserts: src/views/sessions/chat-dashboard/chat-sheet.ts, src/views/sessions/chat-dashboard/status-icon.ts
// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";

const { ChatSheet, SHEET_OPEN_ATTR } = await import("../src/views/sessions/chat-dashboard/chat-sheet.ts");
const { StatusIcon } = await import("../src/views/sessions/chat-dashboard/status-icon.ts");
const { setActiveCard, announceActiveCard } = await import("../src/views/sessions/permission-modal/question-state.ts");

function mount(extra = {}) {
  document.body.innerHTML = "";
  const pane = document.createElement("div");
  const host = document.createElement("div");
  host.className = "cdash";
  const messages = document.createElement("div");
  messages.className = "session-messages";
  pane.append(host, messages);
  document.body.append(pane);
  const onChange = vi.fn();
  const sheet = new ChatSheet({ pane, host, messages, sessionId: () => "s1", onChange, ...extra });
  return { pane, host, messages, onChange, sheet };
}
const panelOf = (host) => host.querySelector(".cs-panel");
const esc = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

describe("ChatSheet", () => {
  it("moves the real transcript into an inert panel and never hides it with display:none", () => {
    const { host, messages, sheet } = mount();
    expect(panelOf(host).contains(messages)).toBe(true);
    expect(panelOf(host).hasAttribute("inert")).toBe(true);
    // The renderer measures this node, so no rule may take it out of layout.
    expect(messages.style.display).toBe("");
    sheet.dispose();
  });

  it("opens and closes: attributes, the pane flag, onChange, and a second open is a no-op", () => {
    const { pane, host, onChange, sheet } = mount();
    sheet.open();
    sheet.open();
    expect(sheet.isOpen).toBe(true);
    expect(pane.hasAttribute(SHEET_OPEN_ATTR)).toBe(true);
    expect(panelOf(host).hasAttribute("inert")).toBe(false);
    expect(host.querySelector(".cs-dock").hasAttribute("data-open")).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    sheet.close();
    expect(sheet.isOpen).toBe(false);
    expect(pane.hasAttribute(SHEET_OPEN_ATTR)).toBe(false);
    expect(panelOf(host).hasAttribute("inert")).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(false);
    sheet.dispose();
  });

  it("Escape closes it, and does not while something nearer owns the key", () => {
    let yielding = true;
    const { sheet } = mount({ yieldEscape: () => yielding });
    sheet.open();
    esc();
    expect(sheet.isOpen).toBe(true);
    yielding = false;
    const overlay = document.createElement("div");
    overlay.className = "lightbox-overlay";
    document.body.append(overlay);
    esc();
    expect(sheet.isOpen).toBe(true);
    overlay.remove();
    esc();
    expect(sheet.isOpen).toBe(false);
    sheet.dispose();
  });

  it("a question card for this chat closes it, and nothing can open it behind the card", async () => {
    const { sheet } = mount();
    sheet.open();
    setActiveCard({ id: "q", sessionId: "s1", teardown: () => {}, getDraft: () => ({}), expand: () => false, isMinimized: () => false });
    await Promise.resolve();
    expect(sheet.isOpen).toBe(false);
    sheet.open();
    expect(sheet.isOpen).toBe(false);
    setActiveCard(null);
    sheet.open();
    expect(sheet.isOpen).toBe(true);
    sheet.dispose();
  });

  it("a card announcing itself while it is still being built does not throw into the sheet", async () => {
    const { sheet } = mount();
    sheet.open();
    // isMinimized answers only once the card finished building: before that it throws.
    let built = false;
    setActiveCard({ id: "q", sessionId: "s1", teardown: () => {}, getDraft: () => ({}), expand: () => false, isMinimized: () => { if (!built) throw new ReferenceError("not yet"); return false; } });
    built = true;
    await Promise.resolve();
    expect(sheet.isOpen).toBe(false);
    setActiveCard(null);
    sheet.dispose();
  });

  it("dispose puts the transcript back beside the dashboard and removes its listeners", () => {
    const { pane, host, messages, sheet } = mount();
    sheet.open();
    sheet.dispose();
    expect(messages.parentElement).toBe(pane);
    expect(pane.hasAttribute(SHEET_OPEN_ATTR)).toBe(false);
    expect(host.querySelector(".cs-dock, .cs-scrim")).toBeNull();
    const before = sheet.isOpen;
    announceActiveCard();
    esc();
    expect(sheet.isOpen).toBe(before);
  });

  it("dispose does not take back a transcript something else already moved", () => {
    const { host, messages, sheet } = mount();
    const elsewhere = document.createElement("section");
    document.body.append(elsewhere);
    elsewhere.append(messages);
    sheet.dispose();
    expect(messages.parentElement).toBe(elsewhere);
    expect(host.querySelector(".cs-panel")).toBeNull();
  });
});

describe("StatusIcon open face", () => {
  it("a click toggles through the callback and the open face flips aria-expanded; a press keeps the draft's focus", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const onToggle = vi.fn();
    const icon = new StatusIcon(host, onToggle);
    const btn = icon.el.querySelector(".cs-ib");
    btn.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    icon.setOpen(true);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(icon.el.hasAttribute("data-open")).toBe(true);
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    btn.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    icon.setOpen(false);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    icon.dispose();
  });
});
