// @vitest-environment jsdom
// asserts: src/views/settings/subviews/models-providers/models-page.ts, src/views/command-palette/settings-index.ts

// Settings > Models & effort: the Who does what cards and role sheet, on their own
// page beside Accounts (no longer a tab of it), opened on the group a project's
// rail asks for.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { apiMock } = vi.hoisted(() => ({
  apiMock: { listAccounts: vi.fn(), listProjects: vi.fn(), getSettings: vi.fn() },
}));
vi.mock("../src/shared/api.ts", () => ({ api: apiMock }));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}), setSettings: vi.fn() }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: vi.fn() }));

const { renderModelsSettingsView } = await import("../src/views/settings/subviews/models-providers/models-page.ts");
const { requestGroupTab } = await import("../src/shared/routing-rules.ts");
const { SETTINGS_PAGES } = await import("../src/views/command-palette/settings-index.ts");

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const PLAN = { id: "p1", label: "Work Max", icon: "briefcase", colour: "#d97757", kind: "subscription", email: "joe@work.example", subscription_tier: "claude_max", config_dir: "", chrome_profile_dir: "", org_uuid: "" };

async function mount() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = await renderModelsSettingsView(root);
  return { root, dispose };
}

beforeEach(() => {
  document.body.innerHTML = "";
  apiMock.listAccounts.mockResolvedValue([PLAN]);
  apiMock.getSettings.mockResolvedValue({ routing: { groups: {} } });
  apiMock.listProjects.mockResolvedValue([{ name: "app", payment_group: "personal" }, { name: "client-app", payment_group: "client" }]);
});

describe("Models & effort page", () => {
  it("draws the role cards and the projects of each group under its own title", async () => {
    const { root, dispose } = await mount();
    expect(root.querySelector(".view-header h2").textContent).toBe("Models & effort");
    await vi.waitFor(() => expect(root.querySelector("#mp-cards-personal .mp-card")).not.toBeNull());
    expect(root.querySelector("#mp-proj-client").textContent).toContain("client-app");
    expect(root.querySelector("#mp-sheet")).not.toBeNull();
    expect(root.querySelector(".acm-tabs, #acc-list")).toBeNull();
    dispose();
  });

  it("opens on the group a project's rail asked for", async () => {
    requestGroupTab("client");
    const { root, dispose } = await mount();
    await vi.waitFor(() => expect(root.querySelector("#mp-cards-client .mp-card")).not.toBeNull());
    expect(root.querySelector("#mp-tab-client").getAttribute("aria-selected")).toBe("true");
    dispose();
  });

  it("is its own Settings page beside Accounts, kept off the phone", () => {
    const accounts = SETTINGS_PAGES.find((p) => p.route === "settings-accounts");
    const models = SETTINGS_PAGES.find((p) => p.route === "settings-models");
    expect(accounts.title).toBe("Accounts");
    expect(models).toMatchObject({ group: "Accounts", title: "Models & effort", desktopOnly: true });
  });
});
