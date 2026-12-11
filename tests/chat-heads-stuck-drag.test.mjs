// @vitest-environment jsdom
// asserts: src/views/sessions/chat-heads-drag.ts
// A head drag that never gets its pointerup (button released outside the window, a re-render that
// swapped the head, a focus change) used to stay armed: the next plain mouse move lifted a head
// nobody was holding and it followed the mouse. Every lost-release path must end the gesture.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/ipc.ts", () => ({ invoke: async () => ({}) }));
vi.mock("../src/shared/settings-update.ts", () => ({ updateSettings: async () => ({}) }));
vi.mock("../src/shared/state.ts", () => ({ setSettings: () => {}, getSettings: () => ({}) }));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => false }));
vi.mock("../src/views/sessions/sidebar-anim.ts", () => ({ holdFlipOnce: () => {} }));
vi.mock("../src/views/sessions/sidebar-hover-card.ts", () => ({ hideHoverCard: () => {} }));

const { attachHeadDrag, headDragInFlight } = await import("../src/views/sessions/chat-heads-drag.ts");

let list;
let dispose;
const render = vi.fn();

function ptr(type, target, init = {}) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(e, { pointerId: 1, pointerType: "mouse", button: 0, buttons: 0, clientX: 0, clientY: 0 }, init);
  target.dispatchEvent(e);
  return e;
}

const head = (id) => list.querySelector(`[data-row-key="${id}"]`);
const down = (id, x = 20, y = 20) => ptr("pointerdown", head(id), { buttons: 1, clientX: x, clientY: y });
const move = (target, x, y, buttons = 1) => ptr("pointermove", target, { buttons, clientX: x, clientY: y });
const lifted = () => !!list.querySelector(".is-dragging") || list.classList.contains("is-reordering");

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<ul id="l">${["a", "b", "c"].map((k) => `<li class="chat-head" data-row-key="${k}"></li>`).join("")}</ul>`;
  list = document.getElementById("l");
  render.mockReset();
  dispose = attachHeadDrag(list, { render, onLongPress: () => {} });
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
});

describe("a head drag always ends", () => {
  it("baseline: a held drag lifts the head and a release drops it", () => {
    down("a");
    move(head("a"), 60, 60);
    expect(lifted()).toBe(true);
    ptr("pointerup", head("a"), { clientX: 60, clientY: 60 });
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("a press whose release was lost never lifts a head on a later move with no button down", () => {
    down("a", 90, 90); // bottom-right edge of the head
    // The button comes up outside the list/window: no pointerup reaches it.
    move(head("b"), 140, 140, 0);
    expect(lifted()).toBe(false);
    expect(headDragInFlight()).toBe(false);
  });

  it("a drag whose pointerup was lost ends on the next mouse move with no button down", () => {
    down("a");
    move(head("a"), 60, 60);
    expect(lifted()).toBe(true);
    move(head("b"), 70, 70, 0);
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("a mouseup anywhere ends a drag that never saw its pointerup", () => {
    down("a");
    move(head("a"), 60, 60);
    document.body.dispatchEvent(new Event("mouseup", { bubbles: true }));
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("a pointerup outside the list ends the drag", () => {
    down("a");
    move(head("a"), 60, 60);
    ptr("pointerup", document.body);
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("losing pointer capture ends the drag", () => {
    down("a");
    move(head("a"), 60, 60);
    ptr("lostpointercapture", head("a"));
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("a touch's implicit capture handing over to the head does not end the drag", () => {
    const face = document.createElement("span");
    head("a").append(face);
    ptr("pointerdown", face, { pointerType: "touch", buttons: 1, clientX: 20, clientY: 20 });
    vi.advanceTimersByTime(500);
    ptr("pointermove", face, { pointerType: "touch", buttons: 1, clientX: 60, clientY: 60 });
    ptr("lostpointercapture", face, { pointerType: "touch" });
    expect(list.querySelector(".is-dragging")).not.toBeNull();
  });

  it("window blur ends the drag", () => {
    down("a");
    move(head("a"), 60, 60);
    window.dispatchEvent(new Event("blur"));
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("Escape ends the drag", () => {
    down("a");
    move(head("a"), 60, 60);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(list.querySelector(".is-dragging")).toBeNull();
  });

  it("a later press anywhere ends the drag it found still armed", () => {
    down("a");
    move(head("a"), 60, 60);
    ptr("pointerdown", document.body, { buttons: 1, clientX: 300, clientY: 300 });
    expect(list.querySelector(".is-dragging")).toBeNull();
  });
});
