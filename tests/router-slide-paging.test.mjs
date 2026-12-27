// @vitest-environment jsdom
// asserts: src/router.ts

// The phone router's two edges around a screen swap: a swipe whose visit throws still lets go of both boxes,
// and a slide transition that starts inside another's never has its direction taken off the root by the first.

import { describe, it, expect, beforeEach, vi } from "vitest";

const popup = { throwOnClose: false };
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => true }));
vi.mock("../src/shared/settings-popup.ts", () => ({
  closeSettingsPopup: () => { if (popup.throwOnClose) throw new Error("popup refused"); },
  opensInSettingsPopup: () => false,
  showInSettingsPopup: async () => {},
}));
vi.mock("../src/shared/global-panel.ts", () => ({ opensInGlobalPanel: () => false }));
vi.mock("../src/shared/navigation.ts", () => ({ setActiveView: () => {}, showView: () => {} }));
vi.mock("../src/shared/back-button.ts", () => ({ noteNavigation: () => {} }));
vi.mock("../src/shared/settings-save.ts", () => ({ captureControlsBaseline: () => {} }));
vi.mock("../src/shared/on-screen-chat.ts", () => ({ noteView: () => {} }));
vi.mock("../src/shared/app-rail.ts", () => ({ syncAppRail: () => {} }));
vi.mock("../src/shared/phone-nav.ts", () => ({ syncPhoneNav: () => {} }));

const router = await import("../src/router.ts");

const render = (name) => (root) => { root.innerHTML = `<div class="screen" data-screen="${name}">${name}</div>`; };
let root;

beforeEach(() => {
  popup.throwOnClose = false;
  delete document.documentElement.dataset.slide;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  document.startViewTransition = undefined;
});

async function boot() {
  root = document.createElement("div");
  document.body.replaceChildren(root);
  router.registerView("sessions", render("sessions"));
  router.registerView("voice", render("voice"));
  router.registerView("dashboard", render("dashboard"));
  window.location.hash = "#sessions";
  router.mountRouter(root);
  await router.navigateTo("sessions");
}

describe("a swipe whose visit throws", () => {
  it("still lets go of both screens", async () => {
    await boot();
    await router.warmScreen("voice");
    const pager = router.beginPaging("voice");
    expect(pager).not.toBeNull();
    expect(root.querySelectorAll(".view-slot.is-paging")).toHaveLength(2);
    popup.throwOnClose = true;
    pager.move(-40);
    await expect(pager.settle(true)).rejects.toThrow("popup refused");
    expect(root.querySelectorAll(".view-slot.is-paging")).toHaveLength(0);
    expect(root.querySelector('[data-slot="voice"]').hasAttribute("data-hidden")).toBe(true);
  });
});

describe("two slide transitions in a row", () => {
  it("the first one ending does not clear the direction the second set", async () => {
    await boot();
    await router.warmScreen("voice");
    await router.warmScreen("dashboard");
    const transitions = [];
    document.startViewTransition = (apply) => {
      apply();
      let end;
      const finished = new Promise((resolve) => { end = resolve; });
      transitions.push(end);
      return { finished };
    };
    // The recorder stands before Chats on the bar: there and back is one slide each way.
    await router.navigateTo("voice");
    expect(document.documentElement.dataset.slide).toBe("back");
    await router.navigateTo("sessions");
    expect(document.documentElement.dataset.slide).toBe("forward");
    // The browser aborts the first transition when the second starts: its `finished` settles while the second still runs.
    transitions[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.dataset.slide).toBe("forward");
    transitions[1]();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.dataset.slide).toBeUndefined();
  });
});
