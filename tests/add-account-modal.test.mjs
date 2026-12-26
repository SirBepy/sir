// @vitest-environment jsdom
// asserts: src/views/settings/subviews/accounts/add-account-modal.ts, src/views/settings/subviews/accounts/add-account-wizard.ts

// The one Add account modal: Account kind first (Claude kinds only on the phone),
// that kind's own form below, and the name, icon and colour every kind sets in
// the add step. A Claude plan hands its picks to the sign-in wizard; every other
// kind is added by its own command, then its picks are written with update_account.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { apiMock, wizardMock } = vi.hoisted(() => ({
  apiMock: {
    addApiCreditAccount: vi.fn(),
    harnessAddCodex: vi.fn(),
    harnessAddGoogle: vi.fn(),
    addEndpointAccount: vi.fn(),
    checkEndpointConnection: vi.fn(),
    updateAccount: vi.fn(),
  },
  wizardMock: { openAddAccountWizard: vi.fn() },
}));
vi.mock("../src/shared/api.ts", () => ({ api: apiMock }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: vi.fn() }));
vi.mock("../src/views/settings/subviews/accounts/add-account-wizard.ts", () => wizardMock);

const modal = await import("../src/views/settings/subviews/accounts/add-account-modal.ts");
const { openAddAccountModal, kindsFor, kindBlocked, defaultLook, iconChoices, lookUpdates } = modal;

const PLAN = { id: "p1", label: "Personal", icon: "user", colour: "#9d7dfc", kind: "subscription" };
const CODEX = { id: "x1", label: "ChatGPT", icon: "open-ai-logo", colour: "#10a37f", kind: "harness", harness: { provider: "codex" } };
const PC = { accounts: [PLAN], remote: false, codexInstalled: true, agyInstalled: true };

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const $ = (sel) => document.querySelector(sel);
const options = () => [...$("#aam-kind").querySelectorAll("option")];
const pickKind = (kind) => {
  const sel = $("#aam-kind");
  sel.value = kind;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
};
const type = (el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };

beforeEach(() => {
  document.body.innerHTML = "";
  for (const m of [...Object.values(apiMock), ...Object.values(wizardMock)]) m.mockReset();
});

describe("kinds", () => {
  it("lists the Claude kinds first, then the other companies, on the PC", () => {
    expect(kindsFor({ remote: false }).map((k) => `${k.group}:${k.kind}`)).toEqual([
      "Claude:subscription", "Claude:api_credit",
      "Other companies:codex", "Other companies:google", "Other companies:kimi_code", "Other companies:deepseek", "Other companies:openrouter", "Other companies:custom",
    ]);
  });

  it("offers only the Claude kinds on the phone, and only the plan can be added there", () => {
    const phone = { accounts: [], remote: true, codexInstalled: false, agyInstalled: false };
    expect(kindsFor(phone).map((k) => k.kind)).toEqual(["subscription", "api_credit"]);
    expect(kindBlocked("subscription", phone)).toBeNull();
    expect(kindBlocked("api_credit", phone)).toBe("add it on the PC");
  });

  it("dims ChatGPT and Google once added or while their program is missing", () => {
    expect(kindBlocked("codex", { ...PC, accounts: [CODEX] })).toBe("already added");
    expect(kindBlocked("codex", { ...PC, codexInstalled: false })).toBe("install Codex on this PC first");
    expect(kindBlocked("google", { ...PC, agyInstalled: false })).toBe("install Antigravity (agy) on this PC first");
    expect(kindBlocked("deepseek", PC)).toBeNull();
  });

  it("starts a Claude plan unnamed on an unused icon, and another company on its own name, mark and colour", () => {
    expect(defaultLook("subscription", [PLAN])).toEqual({ label: "", icon: "briefcase", colour: "#9d7dfc" });
    expect(defaultLook("codex", [])).toEqual({ label: "ChatGPT", icon: "open-ai-logo", colour: "#10a37f" });
    expect(defaultLook("kimi_code", [])).toEqual({ label: "Kimi Code", icon: "moon-stars", colour: "#4ea1ff" });
    expect(iconChoices("codex")[0]).toBe("open-ai-logo");
    expect(iconChoices("subscription")).not.toContain("open-ai-logo");
  });

  it("writes only what the new account does not already wear", () => {
    const created = { label: "ChatGPT", icon: "open-ai-logo", colour: "#10a37f" };
    expect(lookUpdates("codex", created, { label: "ChatGPT", icon: "open-ai-logo", colour: "#10a37f" })).toBeNull();
    expect(lookUpdates("codex", created, { label: "Work GPT", icon: "rocket", colour: "#f472b6" })).toEqual({ label: "Work GPT", icon: "rocket", colour: "#f472b6" });
    // Keeping a provider's mark stores no icon, so the account keeps the mark's own weight.
    expect(lookUpdates("kimi_code", { label: "Kimi Code", icon: "plug", colour: "#0ea5e9" }, { label: "Kimi Code", icon: "moon-stars", colour: "#4ea1ff" })).toEqual({ colour: "#4ea1ff" });
  });
});

describe("the modal", () => {
  it("leads with the Account kind, dims what cannot be added, and keeps the phone to Claude's kinds", () => {
    void openAddAccountModal({ ...PC, accounts: [PLAN, CODEX] });
    const field = $(".aam-kind-field");
    expect(field.querySelector("label").textContent).toBe("Account kind");
    expect($(".aem-body").firstElementChild).toBe(field);
    const codex = options().find((o) => o.value === "codex");
    expect(codex.disabled).toBe(true);
    expect(codex.textContent).toBe("ChatGPT (signs in through Codex) - already added");
    expect($("#aam-label")).not.toBeNull();
    expect($(".aam-picker .icon-grid")).not.toBeNull();
    $(".aam-cancel").click();

    void openAddAccountModal({ accounts: [], remote: true, codexInstalled: false, agyInstalled: false });
    expect(options().map((o) => o.value)).toEqual(["subscription", "api_credit"]);
    expect(options()[1].disabled).toBe(true);
    $(".aam-cancel").click();
  });

  it("hands a Claude plan's name, icon and colour to the sign-in wizard", async () => {
    wizardMock.openAddAccountWizard.mockResolvedValue({ id: "p2" });
    const done = openAddAccountModal(PC);
    expect($(".aam-save").disabled).toBe(true);
    type($("#aam-label"), "Work");
    document.querySelector('.icon-tile[data-icon="rocket"]').click();
    document.querySelector('.swatch[data-colour="#3ecf8e"]').click();
    expect($(".aam-avatar i").className).toBe("ph ph-rocket");
    $(".aam-save").click();
    await expect(done).resolves.toEqual({ id: "p2" });
    expect(wizardMock.openAddAccountWizard).toHaveBeenCalledWith([PLAN], { label: "Work", icon: "rocket", colour: "#3ecf8e" });
    expect($(".aam-overlay")).toBeNull();
  });

  it("settles with nothing added when the sign-in wizard fails to open, so the page's Add button unlocks", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    wizardMock.openAddAccountWizard.mockImplementation(() => { throw new Error("no overlay host"); });
    const done = openAddAccountModal(PC);
    type($("#aam-label"), "Work");
    $(".aam-save").click();
    await expect(done).resolves.toBeNull();
    logged.mockRestore();
  });

  it("adds ChatGPT by its own command, then writes the picked name, icon and colour", async () => {
    apiMock.harnessAddCodex.mockResolvedValue({ ...CODEX });
    apiMock.updateAccount.mockImplementation(async (id, u) => ({ ...CODEX, ...u }));
    const done = openAddAccountModal(PC);
    pickKind("codex");
    expect($("#aam-label").value).toBe("ChatGPT");
    expect($(".aam-form").textContent).toContain("OpenAI's terms apply");
    expect(document.querySelector(".icon-tile.sel").dataset.icon).toBe("open-ai-logo");
    type($("#aam-label"), "GPT at work");
    document.querySelector('.icon-tile[data-icon="briefcase"]').click();
    $(".aam-save").click();
    const added = await done;
    expect(apiMock.harnessAddCodex).toHaveBeenCalledTimes(1);
    expect(apiMock.updateAccount).toHaveBeenCalledWith("x1", { label: "GPT at work", icon: "briefcase" });
    expect(added).toMatchObject({ label: "GPT at work", icon: "briefcase" });
  });

  it("adds an API credit with its key, and wipes the key from the page", async () => {
    apiMock.addApiCreditAccount.mockResolvedValue({ id: "c1", label: "Max credit", icon: "key", colour: "#d97706", kind: "api_credit" });
    apiMock.updateAccount.mockImplementation(async (id, u) => ({ id, ...u }));
    const done = openAddAccountModal(PC);
    pickKind("api_credit");
    type($("#aam-label"), "Max credit");
    expect($(".aam-save").disabled).toBe(true);
    const key = $("#aam-key");
    type(key, "sk-ant-secret");
    expect($(".aam-save").disabled).toBe(false);
    $(".aam-save").click();
    await done;
    expect(apiMock.addApiCreditAccount).toHaveBeenCalledWith("Max credit", "sk-ant-secret");
    // The key mark is the icon the daemon already stamped, so only the colour is written.
    expect(apiMock.updateAccount).toHaveBeenCalledWith("c1", { colour: "#10b981" });
    expect(key.value).toBe("");
  });

  it("adds an Endpoint from its own fields under the picked name", async () => {
    apiMock.addEndpointAccount.mockResolvedValue({ id: "d1", label: "DeepSeek", icon: "plug", colour: "#0ea5e9", kind: "endpoint", endpoint: { preset: "deepseek" } });
    apiMock.updateAccount.mockImplementation(async (id, u) => ({ id, ...u }));
    const done = openAddAccountModal(PC);
    pickKind("deepseek");
    type($("#mpm-key"), "sk-ds");
    $(".aam-save").click();
    await done;
    expect(apiMock.addEndpointAccount).toHaveBeenCalledWith(expect.objectContaining({ label: "DeepSeek", preset: "deepseek", apiKey: "sk-ds" }));
    expect(apiMock.updateAccount).toHaveBeenCalledWith("d1", { colour: "#6f86ff" });
  });

  it("Test connection checks the preset's URL and the typed key, shows the answer, and adds nothing", async () => {
    apiMock.checkEndpointConnection.mockResolvedValue({ ok: false, message: "DeepSeek keys start with sk-. Check this is the DeepSeek key." });
    void openAddAccountModal(PC);
    pickKind("deepseek");
    type($("#mpm-key"), "dummy-key");
    expect($(".mpm-test-fold").classList.contains("on")).toBe(false);
    $(".mpm-test").click();
    await flush();
    expect(apiMock.checkEndpointConnection).toHaveBeenCalledWith({ preset: "deepseek", baseUrl: "https://api.deepseek.com/anthropic", apiKey: "dummy-key" });
    expect($(".mpm-test-fold").classList.contains("on")).toBe(true);
    expect($(".mp-test-line").classList.contains("is-bad")).toBe(true);
    expect($(".mp-test-line").textContent).toContain("DeepSeek keys start with sk-");
    expect(apiMock.addEndpointAccount).not.toHaveBeenCalled();
    // Editing the key folds the old answer away.
    type($("#mpm-key"), "dummy-key-2");
    expect($(".mpm-test-fold").classList.contains("on")).toBe(false);
    $(".aam-cancel").click();
  });

  it("Test connection on a custom endpoint sends the typed URL, and a result for an edited key is dropped", async () => {
    let answer;
    apiMock.checkEndpointConnection.mockImplementation(() => new Promise((r) => { answer = r; }));
    void openAddAccountModal(PC);
    pickKind("custom");
    type($("#mpm-url"), "http://localhost:4000/anthropic");
    type($("#mpm-key"), "k");
    $(".mpm-test").click();
    expect(apiMock.checkEndpointConnection).toHaveBeenCalledWith({ preset: "custom", baseUrl: "http://localhost:4000/anthropic", apiKey: "k" });
    type($("#mpm-key"), "k2");
    answer({ ok: true, message: "looks right" });
    await flush();
    expect($(".mpm-test-fold").classList.contains("on")).toBe(false);
    $(".aam-cancel").click();
  });

  it("a Test connection answer that lands after the kind changed is dropped", async () => {
    let answer;
    apiMock.checkEndpointConnection.mockImplementation(() => new Promise((r) => { answer = r; }));
    void openAddAccountModal(PC);
    pickKind("deepseek");
    type($("#mpm-key"), "dummy-key");
    $(".mpm-test").click();
    pickKind("openrouter");
    answer({ ok: true, message: "looks right" });
    await flush();
    expect($(".mpm-test-fold").classList.contains("on")).toBe(false);
    $(".aam-cancel").click();
  });

  it("keeps a name the user typed when the kind changes, and swaps one still at its default", () => {
    void openAddAccountModal(PC);
    pickKind("codex");
    expect($("#aam-label").value).toBe("ChatGPT");
    pickKind("deepseek");
    expect($("#aam-label").value).toBe("DeepSeek");
    type($("#aam-label"), "Cheap tokens");
    pickKind("openrouter");
    expect($("#aam-label").value).toBe("Cheap tokens");
    $(".aam-cancel").click();
  });

  it("shows a refusal in the modal and lets the user try again", async () => {
    apiMock.harnessAddGoogle.mockRejectedValueOnce(new Error("Antigravity (agy) is not installed."));
    const done = openAddAccountModal(PC);
    pickKind("google");
    $(".aam-save").click();
    await flush();
    expect($(".aam-error").hidden).toBe(false);
    expect($(".aam-error").textContent).toContain("Antigravity (agy) is not installed.");
    expect($(".aam-overlay")).not.toBeNull();
    $(".aam-cancel").click();
    await expect(done).resolves.toBeNull();
  });

  it("ignores Escape and Cancel while an add is in flight", async () => {
    let finish;
    apiMock.harnessAddCodex.mockReturnValue(new Promise((r) => { finish = r; }));
    const done = openAddAccountModal(PC);
    pickKind("codex");
    $(".aam-save").click();
    await flush();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    $(".aam-cancel").click();
    expect($(".aam-overlay")).not.toBeNull();
    finish({ ...CODEX });
    await expect(done).resolves.toMatchObject({ id: "x1" });
  });

  it("still resolves with the new account when its picks could not be written", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    apiMock.harnessAddCodex.mockResolvedValue({ ...CODEX });
    apiMock.updateAccount.mockRejectedValue(new Error("disk full"));
    const done = openAddAccountModal(PC);
    pickKind("codex");
    type($("#aam-label"), "Mine");
    $(".aam-save").click();
    await expect(done).resolves.toMatchObject({ id: "x1", label: "ChatGPT" });
    logged.mockRestore();
  });
});
