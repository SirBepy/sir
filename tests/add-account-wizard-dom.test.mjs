// @vitest-environment jsdom
// Drives the REAL add-account wizard module (openAddAccountWizard) against a
// mocked IPC layer, covering the CLI-login flow (plan limits are read through
// Claude Code's own login, so there is no claude.ai browser step): step
// order, the credentials-already-present case, the "open a /login terminal"
// way out of a profile with credentials but no recorded account, and the
// dismissal rules (no backdrop dismiss, X + confirm past step 1). The true
// side-effect boundary (a real /login terminal) can only be crossed manually
// or by the wdio harness.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../src/shared/api.ts", () => ({
  api: {
    addAccountCreate: vi.fn(),
    addAccountStartCliLogin: vi.fn(),
    addAccountCheckLogin: vi.fn(),
    addAccountCancel: vi.fn().mockResolvedValue(undefined),
    addAccountFinalize: vi.fn(),
  },
}));

import { api } from "../src/shared/api.ts";
import { openAddAccountWizard } from "../src/views/settings/subviews/accounts/add-account-wizard.ts";

const IDENTITY = {
  emailAddress: "joe@example.com",
  organizationUuid: "org-1",
  organizationName: "Joe's Organization",
  organizationType: "claude_max",
  profileFetchedAt: null,
};

const PENDING = { status: "Pending", misdirected: null, credentials_no_profile: false };

function sessionResponse(overrides = {}) {
  return {
    session_id: "sess-1",
    config_dir: "C:/Users/x/.claude-test",
    adopted_existing: false,
    existing_identity: null,
    has_credentials: false,
    ...overrides,
  };
}

/** Flushes pending microtasks so awaited IPC mocks settle. */
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

function stepLabels() {
  return [...document.querySelectorAll(".wz-steps .st")].map((el) => el.textContent.trim());
}

function currentStep() {
  return document.querySelector(".wz-steps .st.cur")?.textContent.trim() ?? "";
}

// Returns { done } (not the bare promise): an async fn's returned promise
// flattens, so returning the wizard's close-promise directly would make
// `await driveToLoginStep()` block until the wizard closes.
async function driveToLoginStep(createOverrides = {}) {
  api.addAccountCreate.mockResolvedValue(sessionResponse(createOverrides));
  const done = openAddAccountWizard([]);
  const name = document.querySelector("#aaw-name");
  name.value = "Test";
  name.dispatchEvent(new Event("input"));
  document.querySelector("#aaw-create-btn").click();
  await flush();
  return { done };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.addAccountStartCliLogin.mockResolvedValue("Claude login - test");
  api.addAccountCheckLogin.mockResolvedValue(PENDING);
});

afterEach(async () => {
  // Close any wizard still open THROUGH ITS OWN X path (confirming the
  // discard if asked) so its document-level keydown listener is removed -
  // wiping the body directly would leak stale handlers into later tests.
  for (let i = 0; i < 5 && document.querySelector(".aaw-overlay"); i++) {
    document.querySelector("#aaw-close-btn")?.click();
    await flush();
    document.querySelector(".app-confirm-ok")?.click();
    await flush();
  }
  document.body.innerHTML = "";
});

describe("add-account wizard - CLI-login flow", () => {
  it("shows the 3 steps on the first step", () => {
    void openAddAccountWizard([]);
    const labels = stepLabels();
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain("Create");
    expect(labels[1]).toContain("CLI login");
    expect(labels[2]).toContain("Finalize");
    expect(labels.join(" | ")).not.toContain("Browser login");
    document.querySelector("#aaw-close-btn").click();
  });

  it("Create goes straight to the CLI login step", async () => {
    await driveToLoginStep();
    expect(currentStep()).toContain("CLI login");
    expect(stepLabels()[1]).toMatch(/^2\s*CLI login/);
    expect(api.addAccountCreate).toHaveBeenCalledWith("Test", null);
    expect(api.addAccountStartCliLogin).toHaveBeenCalledWith("sess-1");
    expect(document.body.textContent).toContain("Claude login - test");
  });

  it("'Open another /login terminal' starts a fresh terminal and clears the no-profile note", async () => {
    api.addAccountCheckLogin.mockResolvedValue({ status: "Pending", misdirected: null, credentials_no_profile: true });
    await driveToLoginStep({ has_credentials: true });
    await flush();
    expect(document.body.textContent).toContain("never recorded which account");
    expect(api.addAccountStartCliLogin).not.toHaveBeenCalled();

    api.addAccountCheckLogin.mockResolvedValue(PENDING);
    document.querySelector("#aaw-open-terminal-btn").click();
    await flush();
    expect(api.addAccountStartCliLogin).toHaveBeenCalledWith("sess-1");
    expect(document.body.textContent).toContain("Claude login - test");
    expect(document.body.textContent).not.toContain("never recorded which account");
  });

  it("a folder that already holds a login opens no terminal and just checks it", async () => {
    await driveToLoginStep({ has_credentials: true });
    expect(currentStep()).toContain("CLI login");
    expect(api.addAccountStartCliLogin).not.toHaveBeenCalled();
    expect(api.addAccountCheckLogin).toHaveBeenCalledWith("sess-1");
    expect(document.body.textContent).toContain("Checking the login already stored");
  });

  it("the CLI login Ready auto-advances to finalize (no manual Continue)", async () => {
    api.addAccountCheckLogin.mockResolvedValue({ status: "Ready", identity: IDENTITY });
    await driveToLoginStep();
    expect(currentStep()).toContain("Finalize");
    expect(document.querySelector("#aaw-finalize-btn")).not.toBeNull();
    expect(document.body.textContent).toContain("joe@example.com");
  });

  it("a mismatched CLI login shows the failure card", async () => {
    api.addAccountCheckLogin.mockResolvedValue({
      status: "Mismatch",
      existing_email: "web@x.com",
      new_email: "cli@x.com",
    });
    await driveToLoginStep();
    expect(document.querySelector(".aaw-error").textContent).toContain("web@x.com");
    expect(document.querySelector(".aaw-error").textContent).toContain("cli@x.com");
  });

  it("a folder with a stored login goes straight to finalize once the check is Ready", async () => {
    api.addAccountCheckLogin.mockResolvedValue({ status: "Ready", identity: IDENTITY });
    await driveToLoginStep({ has_credentials: true });
    expect(currentStep()).toContain("Finalize");
    expect(api.addAccountStartCliLogin).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("joe@example.com");
    expect(document.querySelector("#aaw-finalize-btn").textContent).toContain("Add Test");
  });

  it("finalize submits label/colour/icon and resolves with the account", async () => {
    api.addAccountCheckLogin.mockResolvedValue({ status: "Ready", identity: IDENTITY });
    await driveToLoginStep({ has_credentials: true });
    const account = { id: "acc-1", label: "Test" };
    api.addAccountFinalize.mockResolvedValue(account);

    const done = (async () => {
      document.querySelector("#aaw-finalize-btn").click();
      await flush();
    })();
    await done;
    expect(api.addAccountFinalize).toHaveBeenCalledWith("sess-1", "Test", expect.any(String), expect.any(String));
    expect(document.querySelector(".aaw-overlay")).toBeNull();
  });

  it("with the Add account modal's picks, two login checks that both read Ready save the account once", async () => {
    const checks = [];
    api.addAccountCheckLogin.mockImplementation(() => new Promise((r) => checks.push(r)));
    api.addAccountCreate.mockResolvedValue(sessionResponse());
    api.addAccountFinalize.mockResolvedValue({ id: "acc-1", label: "Work" });
    const done = openAddAccountWizard([], { label: "Work", icon: "rocket", colour: "#3ecf8e" });
    await flush();
    // The automatic check is in flight; a click on Check now starts a second one.
    document.querySelector("#aaw-checknow-btn").click();
    await flush();
    expect(checks).toHaveLength(2);
    for (const r of checks) r({ status: "Ready", identity: IDENTITY });
    await flush();
    await expect(done).resolves.toEqual({ id: "acc-1", label: "Work" });
    expect(api.addAccountFinalize).toHaveBeenCalledTimes(1);
    expect(api.addAccountFinalize).toHaveBeenCalledWith("sess-1", "Work", "#3ecf8e", "rocket");
  });
});

describe("add-account wizard - dismissal rules", () => {
  it("backdrop click does NOT dismiss", () => {
    void openAddAccountWizard([]);
    const overlay = document.querySelector(".aaw-overlay");
    overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.querySelector(".aaw-overlay")).not.toBeNull();
    document.querySelector("#aaw-close-btn").click();
  });

  it("X on step 1 closes immediately without a confirm, resolving null", async () => {
    const done = openAddAccountWizard([]);
    document.querySelector("#aaw-close-btn").click();
    await flush();
    expect(document.querySelector(".app-confirm-overlay")).toBeNull();
    await expect(done).resolves.toBeNull();
    expect(document.querySelector(".aaw-overlay")).toBeNull();
  });

  it("X past step 1 asks; 'Keep going' keeps the wizard open", async () => {
    await driveToLoginStep();
    document.querySelector("#aaw-close-btn").click();
    await flush();
    expect(document.querySelector(".app-confirm-overlay")).not.toBeNull();
    document.querySelector(".app-confirm-cancel").click();
    await flush();
    expect(document.querySelector(".aaw-overlay")).not.toBeNull();
    expect(api.addAccountCancel).not.toHaveBeenCalled();
    // Clean up.
    document.querySelector("#aaw-close-btn").click();
    await flush();
    document.querySelector(".app-confirm-ok").click();
    await flush();
  });

  it("X past step 1 + 'Discard' cancels the backend session and resolves null", async () => {
    const { done } = await driveToLoginStep();
    document.querySelector("#aaw-close-btn").click();
    await flush();
    document.querySelector(".app-confirm-ok").click();
    await flush();
    expect(api.addAccountCancel).toHaveBeenCalledWith("sess-1");
    await expect(done).resolves.toBeNull();
    expect(document.querySelector(".aaw-overlay")).toBeNull();
  });

  it("Escape follows the same confirm rule as the X", async () => {
    await driveToLoginStep();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
    expect(document.querySelector(".app-confirm-overlay")).not.toBeNull();
    document.querySelector(".app-confirm-ok").click();
    await flush();
    expect(document.querySelector(".aaw-overlay")).toBeNull();
  });
});
