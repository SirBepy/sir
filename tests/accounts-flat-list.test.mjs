// @vitest-environment jsdom
// asserts: src/views/settings/subviews/accounts/accounts.ts, src/views/settings/subviews/accounts/account-list-rows.ts, src/views/settings/subviews/accounts/account-meters.ts

// Settings > Accounts: one flat list (the default on top), no company sections,
// billing legend, expiry lines, Terminal row or tabs; one Add account button that
// opens the one modal; quiet placeholder rows while the first read is in flight.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { apiMock, addMock, modalMock } = vi.hoisted(() => ({
  apiMock: {
    listAccounts: vi.fn(),
    getSettings: vi.fn(),
    getAccountIdentity: vi.fn(),
    getAuthStateMap: vi.fn(),
    getUsageMap: vi.fn(),
    onUsageUpdated: vi.fn(),
    getTerminalIdentity: vi.fn(),
    getApiCreditStatus: vi.fn(),
    onApiCreditStatusChanged: vi.fn(),
    getProviderUsage: vi.fn(),
    onProviderUsageChanged: vi.fn(),
    removeAccount: vi.fn(),
    harnessRemoveCodex: vi.fn(),
    harnessAgyInstalled: vi.fn(),
    harnessCodexInstalled: vi.fn(),
  },
  addMock: { openAddAccountModal: vi.fn() },
  modalMock: { openEditEndpointModal: vi.fn(), openReplaceEndpointKeyModal: vi.fn() },
}));
vi.mock("../src/shared/api.ts", () => ({ api: apiMock }));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}), setSettings: vi.fn() }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: vi.fn() }));
vi.mock("../src/shared/confirm.ts", () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock("../src/views/settings/subviews/accounts/add-account-modal.ts", () => addMock);
vi.mock("../src/views/settings/subviews/models-providers/provider-modals.ts", () => modalMock);

let remote = false;
vi.mock("../src/shared/transport.ts", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, isRemote: () => remote };
});

const { renderAccountsSettingsView } = await import("../src/views/settings/subviews/accounts/accounts.ts");

const base = { email: "", subscription_tier: "", config_dir: "", chrome_profile_dir: "", org_uuid: "", fleet_eligible: false };
const PERSONAL = { ...base, id: "p1", label: "Personal", icon: "user", colour: "#9d7dfc", kind: "subscription", email: "joe@example.com", subscription_tier: "claude_max_20x" };
const WORK = { ...base, id: "p2", label: "Work", icon: "briefcase", colour: "#f5a623", kind: "subscription", email: "joe@work.example", subscription_tier: "claude_max" };
const CREDIT = { ...base, id: "c1", label: "Max API credit", icon: "key", colour: "#d97706", kind: "api_credit" };
const KIMI = { ...base, id: "k1", label: "Kimi personal", icon: "plug", colour: "#0ea5e9", kind: "endpoint", endpoint: { preset: "kimi_code", base_url: "https://api.kimi.ai/coding/", auth_style: "bearer", models: [] } };
const CODEX = { ...base, id: "x1", label: "ChatGPT", icon: "open-ai-logo", colour: "#10a37f", kind: "harness", harness: { provider: "codex", tier: "Plus", models: [] } };

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

async function mount(accounts, { defaultId = null } = {}) {
  apiMock.listAccounts.mockResolvedValue(accounts);
  apiMock.getSettings.mockResolvedValue({ default_account_id: defaultId });
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = await renderAccountsSettingsView(root);
  await flush();
  return { root, dispose };
}

const rowIds = (root) => [...root.querySelectorAll("#acc-list .acc-row[data-id]")].map((r) => r.dataset.id);
const row = (root, id) => root.querySelector(`#acc-list .acc-row[data-id="${id}"]`);

beforeEach(() => {
  remote = false;
  document.body.innerHTML = "";
  for (const m of [...Object.values(apiMock), ...Object.values(addMock), ...Object.values(modalMock)]) m.mockReset();
  apiMock.getAccountIdentity.mockResolvedValue(null);
  apiMock.getAuthStateMap.mockResolvedValue({});
  apiMock.getUsageMap.mockResolvedValue({});
  apiMock.onUsageUpdated.mockReturnValue(() => {});
  apiMock.getApiCreditStatus.mockResolvedValue({});
  apiMock.onApiCreditStatusChanged.mockReturnValue(() => {});
  apiMock.getProviderUsage.mockResolvedValue({ usage: {}, tokens: {} });
  apiMock.onProviderUsageChanged.mockReturnValue(() => {});
  apiMock.harnessAgyInstalled.mockResolvedValue(false);
  apiMock.harnessCodexInstalled.mockResolvedValue(true);
});

describe("the flat list", () => {
  it("is one list of every kind, the default on top, with no sections, legend, tabs or Terminal row", async () => {
    const { root, dispose } = await mount([WORK, CREDIT, PERSONAL, KIMI, CODEX], { defaultId: "p1" });
    expect(rowIds(root)).toEqual(["p1", "p2", "c1", "k1", "x1"]);
    expect(root.querySelector(".acm-prov, .acm-legend, .acm-tabs, #acc-terminal-identity, .mp-badge")).toBeNull();
    expect(row(root, "p1").querySelector(".acc-default-badge")?.textContent).toBe("default");
    expect(row(root, "p2").querySelector(".acc-default-badge")).toBeNull();
    expect(root.querySelector(".view-header h2").textContent).toBe("Accounts");
    dispose();
  });

  it("says which company each account is on the line under its name", async () => {
    const { root, dispose } = await mount([PERSONAL, KIMI, CODEX]);
    expect(row(root, "p1").querySelector(".acc-sub").textContent).toBe("Claude Max 20x · joe@example.com");
    expect(row(root, "k1").querySelector(".acc-sub").textContent).toBe("Kimi Code · api.kimi.ai");
    expect(row(root, "x1").querySelector(".acc-sub").textContent).toBe("ChatGPT Plus, through Codex");
    dispose();
  });

  it("draws no expiry lines, only a warning once a sign-in is about to end", async () => {
    const soon = BigInt(Date.now() + 2 * 24 * 3600 * 1000 + 60_000);
    const later = BigInt(Date.now() + 40 * 24 * 3600 * 1000);
    apiMock.getAccountIdentity.mockImplementation(async (id) => ({
      oauthAccount: { emailAddress: id === "p1" ? "joe@example.com" : "joe@work.example", organizationType: "claude_max" },
      hasCookie: true, drift: false, tokenExpiresAt: later, refreshTokenExpiresAt: id === "p2" ? soon : later,
    }));
    const { root, dispose } = await mount([PERSONAL, WORK]);
    expect(root.querySelector(".acc-sub-expiry")).toBeNull();
    expect(row(root, "p1").querySelector(".acc-drift-warning")).toBeNull();
    expect(row(root, "p2").querySelector(".acc-drift-warning").textContent.trim()).toBe("Its sign-in ends in 2 days. Reauth from the menu.");
    dispose();
  });

  it("draws a plan's 5h and week meters from the usage map, and none while nothing was read", async () => {
    apiMock.getUsageMap.mockResolvedValue({ p1: { session_pct: 34, weekly_pct: 61, session_resets_at: null, weekly_resets_at: null, session_limited: true } });
    const { root, dispose } = await mount([PERSONAL, WORK]);
    const bars = [...row(root, "p1").querySelectorAll(".acc-use b")].map((b) => b.style.getPropertyValue("--w"));
    expect(bars).toEqual(["34%", "61%"]);
    expect(row(root, "p2").querySelector(".acc-use").innerHTML).toBe("");
    dispose();
  });

  it("repaints the plan meters in place after a usage poll, keeping the row", async () => {
    let onUsage = () => {};
    apiMock.onUsageUpdated.mockImplementation((cb) => { onUsage = cb; return () => {}; });
    const { root, dispose } = await mount([PERSONAL]);
    const before = row(root, "p1");
    apiMock.getUsageMap.mockResolvedValue({ p1: { session_pct: 80, weekly_pct: 10, session_resets_at: null, weekly_resets_at: null, session_limited: true } });
    onUsage();
    await flush();
    expect(row(root, "p1")).toBe(before);
    expect(before.querySelector(".acc-use b").style.getPropertyValue("--w")).toBe("80%");
    dispose();
  });

  it("wears each account's own icon and colour, and its provider's when it has none (old stored shape)", async () => {
    const old = { ...KIMI, id: "k2", icon: "", colour: "" };
    const { root, dispose } = await mount([WORK, KIMI, old]);
    expect(row(root, "p2").querySelector(".account-icon-badge i").className).toBe("ph ph-briefcase");
    expect(row(root, "p2").style.getPropertyValue("--acc")).toBe("#f5a623");
    // The daemon's stamped look and an empty one both read as not chosen.
    for (const id of ["k1", "k2"]) {
      expect(row(root, id).querySelector(".account-icon-badge i").className).toBe("ph-fill ph-moon-stars");
      expect(row(root, id).style.getPropertyValue("--acc")).toBe("#4ea1ff");
    }
    dispose();
  });
});

describe("loading and empty", () => {
  it("shows quiet placeholder rows until the first read lands, never a blank list", async () => {
    let release;
    apiMock.listAccounts.mockReturnValue(new Promise((r) => { release = r; }));
    apiMock.getSettings.mockResolvedValue({});
    const root = document.createElement("div");
    document.body.appendChild(root);
    const pending = renderAccountsSettingsView(root);
    await flush();
    const list = root.querySelector("#acc-list");
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(list.querySelectorAll(".v-skeleton").length).toBeGreaterThan(0);
    release([PERSONAL]);
    const dispose = await pending;
    await flush();
    expect(list.hasAttribute("aria-busy")).toBe(false);
    expect(list.querySelector(".v-skeleton")).toBeNull();
    expect(rowIds(root)).toEqual(["p1"]);
    dispose();
  });

  it("says there are no accounts yet only after the read", async () => {
    const { root, dispose } = await mount([]);
    expect(root.querySelector("#acc-list .v-empty-title").textContent).toBe("No accounts yet");
    dispose();
  });

  it("shows the error card with Retry when the first read fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    apiMock.listAccounts.mockRejectedValue(new Error("down"));
    apiMock.getSettings.mockResolvedValue({});
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = await renderAccountsSettingsView(root);
    await flush();
    expect(root.querySelector("#acc-retry-btn")).not.toBeNull();
    apiMock.listAccounts.mockResolvedValue([PERSONAL]);
    root.querySelector("#acc-retry-btn").click();
    await flush();
    expect(rowIds(root)).toEqual(["p1"]);
    expect(root.querySelector("#acc-retry-btn")).toBeNull();
    dispose();
    logged.mockRestore();
  });
});

describe("Add account", () => {
  it("opens the one modal with what it needs, and refreshes once an account was added", async () => {
    const { root, dispose } = await mount([PERSONAL]);
    addMock.openAddAccountModal.mockResolvedValue({ id: "k1" });
    // The modal is given the list as it is now; the refresh after the add reads the new one.
    apiMock.listAccounts.mockResolvedValueOnce([PERSONAL]).mockResolvedValue([PERSONAL, KIMI]);
    root.querySelector("#acc-add-btn").click();
    await flush();
    await flush();
    expect(addMock.openAddAccountModal).toHaveBeenCalledWith({ accounts: [PERSONAL], remote: false, codexInstalled: true, agyInstalled: false });
    expect(rowIds(root)).toEqual(["p1", "k1"]);
    dispose();
  });

  it("keeps one modal open at a time", async () => {
    let finish;
    addMock.openAddAccountModal.mockReturnValue(new Promise((r) => { finish = r; }));
    const { root, dispose } = await mount([PERSONAL]);
    root.querySelector("#acc-add-btn").click();
    await flush();
    root.querySelector("#acc-add-btn").click();
    await flush();
    expect(addMock.openAddAccountModal).toHaveBeenCalledTimes(1);
    finish(null);
    dispose();
  });

  it("drops a read that lands after the page closed: no rows painted, no watch restarted", async () => {
    const { root, dispose } = await mount([PERSONAL, KIMI]);
    addMock.openAddAccountModal.mockResolvedValue({ id: "p2" });
    let land;
    apiMock.listAccounts.mockResolvedValueOnce([PERSONAL, KIMI]).mockReturnValue(new Promise((r) => { land = r; }));
    root.querySelector("#acc-add-btn").click();
    await flush();
    dispose();
    const watchesBefore = apiMock.onProviderUsageChanged.mock.calls.length + apiMock.onApiCreditStatusChanged.mock.calls.length;
    land([PERSONAL, KIMI, WORK]);
    await flush();
    expect(rowIds(root)).toEqual(["p1", "k1"]);
    expect(apiMock.onProviderUsageChanged.mock.calls.length + apiMock.onApiCreditStatusChanged.mock.calls.length).toBe(watchesBefore);
  });
});

describe("menus", () => {
  it("gives each kind its own items, Edit on every one", async () => {
    const { root, dispose } = await mount([PERSONAL, CREDIT, KIMI, CODEX], { defaultId: "p1" });
    const items = (id) => [...row(root, id).querySelectorAll(".menu-item")].map((i) => i.textContent.trim());
    expect(items("p1")).toEqual(["Edit", "Reauth", "Log out", "Remove"]);
    expect(items("c1")).toEqual(["Edit", "Connect Console", "Replace API key", "Refresh balance", "Remove"]);
    expect(items("k1")).toEqual(["Edit", "Connection", "Replace API key", "Remove"]);
    expect(items("x1")).toEqual(["Edit", "Remove"]);
    expect(apiMock.getAccountIdentity).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("routes an Endpoint's Connection to its own modal and a ChatGPT Remove to the harness", async () => {
    modalMock.openEditEndpointModal.mockResolvedValue(null);
    apiMock.harnessRemoveCodex.mockResolvedValue(undefined);
    const { root, dispose } = await mount([KIMI, CODEX]);
    row(root, "k1").querySelector('[data-act="edit"]').click();
    await flush();
    expect(modalMock.openEditEndpointModal).toHaveBeenCalledWith(expect.objectContaining({ id: "k1" }));
    row(root, "x1").querySelector('[data-act="remove"]').click();
    await flush();
    expect(apiMock.harnessRemoveCodex).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("removes a row the keyed list folds away, leaving the others in place", async () => {
    apiMock.removeAccount.mockResolvedValue(undefined);
    const { root, dispose } = await mount([PERSONAL, WORK]);
    const kept = row(root, "p1");
    apiMock.listAccounts.mockResolvedValue([PERSONAL]);
    row(root, "p2").querySelector(".acc-menu-remove").click();
    await flush();
    await flush();
    expect(apiMock.removeAccount).toHaveBeenCalledWith("p2");
    expect(row(root, "p1")).toBe(kept);
    dispose();
  });
});

describe("on the phone", () => {
  it("lists only the Claude kinds and says other companies are added on the PC", async () => {
    remote = true;
    const { root, dispose } = await mount([PERSONAL, CREDIT, KIMI, CODEX]);
    expect(rowIds(root)).toEqual(["p1", "c1"]);
    expect(root.querySelector(".acc-explainer").textContent).toContain("Accounts of other companies are added on the PC.");
    expect(apiMock.harnessCodexInstalled).not.toHaveBeenCalled();
    dispose();
  });

  it("never asks for a plan's identity, which the phone transport refuses, and reads the stored plan instead", async () => {
    remote = true;
    apiMock.getAccountIdentity.mockRejectedValue(new Error("get_account_identity is not available on the remote (phone) client"));
    const { root, dispose } = await mount([PERSONAL]);
    expect(apiMock.getAccountIdentity).not.toHaveBeenCalled();
    expect(root.querySelector("#acc-retry-btn")).toBeNull();
    expect(row(root, "p1").querySelector(".acc-sub").textContent).toBe("Claude Max 20x · joe@example.com");
    dispose();
  });

  it("opens the modal as the phone's, never asking the PC's programs", async () => {
    remote = true;
    addMock.openAddAccountModal.mockResolvedValue(null);
    const { root, dispose } = await mount([]);
    root.querySelector("#acc-add-btn").click();
    await flush();
    expect(addMock.openAddAccountModal).toHaveBeenCalledWith({ accounts: [], remote: true, codexInstalled: false, agyInstalled: false });
    expect(apiMock.harnessAgyInstalled).not.toHaveBeenCalled();
    dispose();
  });
});
