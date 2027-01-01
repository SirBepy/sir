// @vitest-environment jsdom
// asserts: src/router.ts

// A window opened with no hash lands on Chats (`sessions`), where boot opens Jarvis. The old Dashboard screen
// was the default before it was removed, so this pins the new landing on both the desktop and the phone router.

import { describe, it, expect, beforeEach, vi } from "vitest";

const transport = { remote: false };
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => transport.remote }));
vi.mock("../src/shared/settings-popup.ts", () => ({
  closeSettingsPopup: () => {},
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

let root;

beforeEach(() => {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  document.startViewTransition = undefined;
  window.location.hash = "";
  root = document.createElement("div");
  document.body.replaceChildren(root);
});

async function mountWithNoHash() {
  const rendered = [];
  for (const name of ["sessions", "voice", "schedule"]) {
    router.registerView(name, (el) => {
      rendered.push(name);
      el.innerHTML = `<div data-screen="${name}">${name}</div>`;
    });
  }
  router.mountRouter(root);
  await vi.waitFor(() => expect(rendered.length).toBeGreaterThan(0));
  return rendered;
}

describe("the router's default view", () => {
  it("is Chats, the view that carries Jarvis", () => {
    expect(router.DEFAULT_VIEW).toBe("sessions");
  });

  for (const remote of [false, true]) {
    it(`renders Chats first in a window with no hash (${remote ? "phone" : "desktop"} router)`, async () => {
      transport.remote = remote;
      const rendered = await mountWithNoHash();
      expect(rendered[0]).toBe("sessions");
      expect(root.querySelector('[data-screen="sessions"]')).not.toBeNull();
      expect(root.querySelector('[data-screen="schedule"]')).toBeNull();
    });
  }

  it("keeps a hash that names another view", async () => {
    transport.remote = false;
    window.location.hash = "#schedule";
    const rendered = await mountWithNoHash();
    expect(rendered[0]).toBe("schedule");
  });
});
