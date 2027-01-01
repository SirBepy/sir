// @vitest-environment jsdom
// asserts: src/views/settings/subviews/models-providers/models-page.ts, src/views/settings/subviews/models-providers/models-providers.ts, src/views/command-palette/settings-index.ts

// Settings > Models & effort: one table, a row per chat kind and job, its
// account, model and effort changed in the row; a For dropdown picks the
// payment group. The New chat row's model and effort are Settings'
// defaultModel / defaultEffort, the keys Chat defaults wrote, so settings
// stored before the table read and save the same.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { apiMock, saved, remote } = vi.hoisted(() => ({
  apiMock: { listAccounts: vi.fn(), listProjects: vi.fn(), getSettings: vi.fn() },
  // Every settings object an updateSettings call produced, in order, from the stored settings of the test.
  saved: { stored: {}, writes: [] },
  remote: { on: false },
}));
vi.mock("../src/shared/api.ts", () => ({ api: apiMock }));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}), setSettings: vi.fn() }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: vi.fn() }));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => remote.on }));
vi.mock("../src/views/sessions/new-session-cache.ts", () => ({ settingsData: () => ({ ready: Promise.resolve({}) }) }));
vi.mock("../src/shared/settings-update.ts", () => ({
  updateSettings: vi.fn(async (fn) => {
    const fresh = structuredClone(saved.stored);
    const out = fn(fresh) ?? fresh;
    saved.stored = out;
    saved.writes.push(structuredClone(out));
    return out;
  }),
}));

await import("../src/shared/cc-select/cc-select.ts");
const { renderModelsSettingsView } = await import("../src/views/settings/subviews/models-providers/models-page.ts");
const { requestGroupTab } = await import("../src/shared/routing-rules.ts");
const { SETTINGS_PAGES } = await import("../src/views/command-palette/settings-index.ts");
const { showToast } = await import("../src/shared/toast.ts");

const PLAN = { id: "p1", label: "Work Max", icon: "briefcase", colour: "#d97757", kind: "subscription", email: "joe@work.example", subscription_tier: "claude_max", config_dir: "", chrome_profile_dir: "", org_uuid: "" };
const HOME = { ...PLAN, id: "p2", label: "Home Pro", icon: "user", colour: "#8b5cf6" };

// Settings as they were stored before the table: rules per group, and Chat defaults' own keys with a full model id.
const OLD_SHAPE = {
  routing: { groups: {
    personal: {
      build: { account_id: "p1", model: "opus", effort: "high", fallback: { kind: "wait" } },
      new_chat: { account_id: "p2", model: "haiku", effort: "low" },
    },
    client: { main_chat: { account_id: "p1", model: "sonnet" } },
  } },
  defaultModel: "claude-opus-4-8",
  defaultEffort: "xhigh",
  default_account_id: "p2",
  models: ["haiku", "sonnet", "opus"],
};

async function mount(settings = OLD_SHAPE) {
  saved.stored = structuredClone(settings);
  apiMock.getSettings.mockResolvedValue(structuredClone(settings));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = await renderModelsSettingsView(root);
  return { root, dispose };
}

const rowOf = (root, kind) => root.querySelector(`.mp-tr[data-kind="${kind}"]`);
const cellOf = (root, kind, cell) => rowOf(root, kind)?.querySelector(`[data-cell="${cell}"]`);
// What a dropdown's closed face reads (its options are list data, never drawn in place).
const face = (el) => el.querySelector(".ccs-value")?.textContent.trim();
const loaded = (root) => vi.waitFor(() => expect(root.querySelector(".mp-tr:not(.is-loading)")).not.toBeNull());
function pick(el, value) {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = "";
  saved.writes = [];
  remote.on = false;
  showToast.mockClear();
  apiMock.listAccounts.mockResolvedValue([PLAN, HOME]);
  apiMock.listProjects.mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); });

describe("Models & effort page", () => {
  it("draws every row's name with quiet bars before the rules load, never a blank page", async () => {
    let release;
    apiMock.listAccounts.mockReturnValue(new Promise((r) => { release = r; }));
    const { root, dispose } = await mount();
    expect(root.querySelector(".view-header h2").textContent).toBe("Models & effort");
    expect(root.querySelectorAll(".mp-tr.is-loading")).toHaveLength(13);
    expect(rowOf(root, "main_chat").textContent).toContain("Main chat");
    expect(root.querySelector(".mp-bulk .v-skeleton")).not.toBeNull();
    release([PLAN, HOME]);
    await loaded(root);
    expect(root.querySelectorAll(".mp-tr")).toHaveLength(13);
    expect(root.querySelector(".mp-tr.is-loading, .mp-bulk .v-skeleton")).toBeNull();
    expect(root.querySelector("#mp-bulk-personal .mp-bulk-go")).not.toBeNull();
    dispose();
  });

  it("reads old-shape rules and Chat defaults' keys into the rows as before", async () => {
    const { root, dispose } = await mount();
    await loaded(root);
    expect(cellOf(root, "build", "account").value).toBe("p1");
    expect(cellOf(root, "build", "model").value).toBe("opus");
    expect(cellOf(root, "build", "effort").value).toBe("high");
    expect(rowOf(root, "build").textContent).toContain("Waits at limit");
    // The New chat row: its rule's account, Settings' default model (a full id reads as its family) and effort.
    expect(cellOf(root, "new_chat", "account").value).toBe("p2");
    expect(cellOf(root, "new_chat", "model").value).toBe("opus");
    expect(cellOf(root, "new_chat", "effort").value).toBe("xhigh");
    // A chat kind with no rule names the same defaults.
    expect(face(cellOf(root, "main_chat", "model"))).toBe("Opus (default)");
    expect(face(cellOf(root, "main_chat", "account"))).toBe("Home Pro (default)");
    // The New chat rule's own model and effort still steer a chat another chat starts, so the row says so.
    expect(rowOf(root, "new_chat").querySelector(".mp-chip-row").textContent).toContain("Started by a chat: Haiku, Low");
    dispose();
  });

  it("falls back to Sonnet at high effort when no default was ever stored, as the new-chat picker does", async () => {
    const { root, dispose } = await mount({ routing: { groups: {} } });
    await loaded(root);
    expect(cellOf(root, "new_chat", "model").value).toBe("sonnet");
    expect(cellOf(root, "new_chat", "effort").value).toBe("high");
    expect(root.querySelector("#mp-offer-sum").textContent).toBe("haiku, sonnet, opus, fable");
    dispose();
  });

  it("a New chat model or effort change writes defaultModel / defaultEffort and takes only that field off an old New chat rule", async () => {
    const { root, dispose } = await mount();
    await loaded(root);
    pick(cellOf(root, "new_chat", "model"), "sonnet");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].defaultModel).toBe("sonnet");
    const others = { ...OLD_SHAPE.routing.groups.personal };
    delete others.new_chat;
    expect(saved.writes[0].routing.groups).toEqual({ personal: { ...others, new_chat: { account_id: "p2", effort: "low" } }, client: OLD_SHAPE.routing.groups.client });
    expect(rowOf(root, "new_chat").textContent).toContain("Started by a chat: Low");
    pick(cellOf(root, "new_chat", "effort"), "low");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(2));
    expect(saved.writes[1]).toMatchObject({ defaultModel: "sonnet", defaultEffort: "low" });
    expect(saved.writes[1].routing.groups.personal).toEqual({ ...others, new_chat: { account_id: "p2" } });
    expect(rowOf(root, "new_chat").textContent).not.toContain("Started by a chat");
    // The redrawn row keeps the pick, and a rule-less chat row follows the new default.
    expect(cellOf(root, "new_chat", "model").value).toBe("sonnet");
    expect(face(cellOf(root, "main_chat", "effort"))).toBe("Low (default)");
    dispose();
  });

  it("a job's effort change keeps the rest of its stored rule, fallback included", async () => {
    const { root, dispose } = await mount();
    await loaded(root);
    pick(cellOf(root, "build", "effort"), "low");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].routing.groups.personal.build).toEqual({ account_id: "p1", model: "opus", effort: "low", fallback: { kind: "wait" } });
    expect(saved.writes[0].routing.groups.client).toEqual(OLD_SHAPE.routing.groups.client);
    expect(saved.writes[0].defaultModel).toBe("claude-opus-4-8");
    expect(cellOf(root, "build", "effort").value).toBe("low");
    // Back to Default drops the field, and an empty rule is dropped whole.
    pick(cellOf(root, "plan", "model"), "opus");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(2));
    expect(saved.writes[1].routing.groups.personal.plan).toEqual({ model: "opus" });
    pick(cellOf(root, "plan", "model"), "");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(3));
    expect(saved.writes[2].routing.groups.personal.plan).toBeUndefined();
    dispose();
  });

  it("a row's new account that drops its model or range says so, and Undo puts the rule back", async () => {
    const settings = structuredClone(OLD_SHAPE);
    settings.routing.groups.personal.plan = { model: "opus", range: { min_model: "sonnet", max_model: "opus" } };
    const kimi = { ...PLAN, id: "k1", label: "Kimi", kind: "endpoint", endpoint: { preset: "kimi_code", base_url: "https://x", auth_style: "bearer", models: ["k3"] } };
    apiMock.listAccounts.mockResolvedValue([PLAN, HOME, kimi]);
    const { root, dispose } = await mount(settings);
    await loaded(root);
    pick(cellOf(root, "plan", "account"), "k1");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].routing.groups.personal.plan).toEqual({ account_id: "k1" });
    expect(showToast).toHaveBeenCalledTimes(1);
    const [text, opts] = showToast.mock.calls[0];
    expect(text).toBe("Plan lost its model, range: the new account works differently.");
    opts.action.onClick();
    await vi.waitFor(() => expect(saved.writes).toHaveLength(2));
    expect(saved.writes[1].routing.groups.personal.plan).toEqual(settings.routing.groups.personal.plan);
    expect(cellOf(root, "plan", "account").value).toBe("");
    expect(cellOf(root, "plan", "model").value).toBe("opus");
    // A change that loses nothing stays quiet.
    pick(cellOf(root, "build", "account"), "p2");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(3));
    expect(showToast).toHaveBeenCalledTimes(1);
    // An Undo offered before a later edit of the same row leaves that edit alone.
    pick(cellOf(root, "plan", "account"), "k1");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(4));
    const late = showToast.mock.calls[1][1];
    pick(cellOf(root, "plan", "model"), "k3");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(5));
    late.action.onClick();
    expect(showToast.mock.calls[2][0]).toBe("Plan changed again since, so it was left as it is.");
    await new Promise((r) => setTimeout(r, 20));
    expect(saved.writes).toHaveLength(5);
    expect(saved.stored.routing.groups.personal.plan).toEqual({ account_id: "k1", model: "k3" });
    dispose();
  });

  it("the For dropdown shows the other group's rules, and opens on the group a project's rail asked for", async () => {
    const { root, dispose } = await mount();
    await loaded(root);
    pick(root.querySelector("#mp-for"), "client");
    expect(cellOf(root, "main_chat", "model").value).toBe("sonnet");
    expect(cellOf(root, "build", "model").value).toBe("");
    expect(root.querySelector("#mp-bulk-client .mp-bulk-go")).not.toBeNull();
    pick(cellOf(root, "build", "model"), "opus");
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].routing.groups.client.build).toEqual({ model: "opus" });
    dispose();
    // jsdom's id lookup finds the first page's ids before the second's, so the first page leaves as it would in the app.
    root.remove();

    requestGroupTab("client");
    const again = await mount();
    await loaded(again.root);
    expect(again.root.querySelector("#mp-for").value).toBe("client");
    expect(cellOf(again.root, "main_chat", "model").value).toBe("sonnet");
    again.dispose();
  });

  it("the caret opens the side panel with the limit and range, and Done puts the keyboard back on the caret", async () => {
    const { root, dispose } = await mount();
    await loaded(root);
    rowOf(root, "build").querySelector(".mp-row-go").click();
    expect(root.querySelector("#mp-sheet").classList.contains("open")).toBe(true);
    expect(root.querySelector("#mp-sh-title").textContent).toBe("Build");
    expect(root.querySelector("#sh-then")).not.toBeNull();
    expect(root.querySelector("#sh-flex")).not.toBeNull();
    root.querySelector("#mp-sh-done").click();
    expect(root.querySelector("#mp-sheet").classList.contains("open")).toBe(false);
    expect(document.activeElement).toBe(rowOf(root, "build").querySelector(".mp-row-go"));
    // The New chat panel leaves model and effort to the row.
    expect(root.querySelector("#mp-sh-reset").textContent.trim()).toBe("Reset to default");
    rowOf(root, "new_chat").querySelector(".mp-row-go").click();
    expect(root.querySelector("#sh-model")).toBeNull();
    expect(root.querySelector("#sh-acc")).not.toBeNull();
    // Its Reset clears the rule only; the model and effort stay Settings' default.
    expect(root.querySelector("#mp-sh-reset").textContent.trim()).toBe("Reset account and limit");
    root.querySelector("#mp-sh-reset").click();
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].routing.groups.personal.new_chat).toBeUndefined();
    expect(saved.writes[0].defaultModel).toBe("claude-opus-4-8");
    dispose();
  });

  it("the offered models fold saves the list Chat defaults kept, and the rows offer it", async () => {
    const { root, dispose } = await mount();
    await loaded(root);
    const toggle = root.querySelector("#mp-offer-toggle");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(root.querySelector("#mp-offer-fold").classList.contains("on")).toBe(true);
    const input = root.querySelector("#mp-offer-input");
    expect(input.value).toBe("haiku, sonnet, opus");
    vi.useFakeTimers();
    input.value = "sonnet, opus, sonnet, fable";
    input.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(400);
    vi.useRealTimers();
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].models).toEqual(["sonnet", "opus", "fable"]);
    expect(saved.writes[0].defaultModel).toBe("claude-opus-4-8");
    expect([...cellOf(root, "plan", "model").querySelectorAll("option")].map((o) => o.value)).toEqual(["", "sonnet", "opus", "fable"]);
    dispose();
  });

  it("the offered models field opens once the stored list is in, and a list typed just before leaving is still saved", async () => {
    let release;
    apiMock.listAccounts.mockReturnValue(new Promise((r) => { release = r; }));
    const { root, dispose } = await mount();
    const input = root.querySelector("#mp-offer-input");
    expect(input.disabled).toBe(true);
    release([PLAN, HOME]);
    await loaded(root);
    expect(input.disabled).toBe(false);
    vi.useFakeTimers();
    input.value = "opus";
    input.dispatchEvent(new Event("input"));
    dispose();
    vi.useRealTimers();
    await vi.waitFor(() => expect(saved.writes).toHaveLength(1));
    expect(saved.writes[0].models).toEqual(["opus"]);
  });

  it("on the phone leaves only model and effort live and says where the rest is changed", async () => {
    remote.on = true;
    const { root, dispose } = await mount();
    await loaded(root);
    expect(root.querySelector(".mp-ro-hint")).not.toBeNull();
    expect(root.querySelectorAll(".mp-cell-sel")).toHaveLength(39);
    const live = [...root.querySelectorAll(".mp-cell-sel:not([disabled])")];
    expect(live).toHaveLength(26);
    expect(live.every((el) => el.dataset.cell === "model" || el.dataset.cell === "effort")).toBe(true);
    expect(root.querySelector(".mp-row-go")).toBeNull();
    expect(root.querySelector(".mp-bulk-go").disabled).toBe(true);
    expect(root.querySelector("#mp-offer-input").disabled).toBe(true);
    expect(cellOf(root, "new_chat", "model").value).toBe("opus");
    dispose();
  });

  it("is its own Settings page beside Accounts, on the phone too", () => {
    const accounts = SETTINGS_PAGES.find((p) => p.route === "settings-accounts");
    const models = SETTINGS_PAGES.find((p) => p.route === "settings-models");
    expect(accounts.title).toBe("Accounts");
    expect(models).toMatchObject({ group: "Accounts", title: "Models & effort" });
    expect(models.desktopOnly).toBeUndefined();
  });
});
