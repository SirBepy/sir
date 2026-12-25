// @vitest-environment jsdom
// asserts: src/shared/provider-meta.ts, src/shared/account-chip.ts, src/views/settings/subviews/accounts/edit-account-modal.ts, src/views/settings/subviews/accounts/account-meters.ts, src/views/settings/subviews/accounts/wizard-logic.ts

// Every account wears the icon and colour its owner picked. An account stored
// before it had one (empty fields, the old accounts.json shape) or with the look
// the daemon stamps on a new key account reads as "not chosen" and wears its
// provider's, and nothing else about it changes. The usage meters never draw an
// unknown figure as 0%, and a sign-in warns only once it is about to end.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/api.ts", () => ({ api: { listProjects: vi.fn(async () => []) } }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn() }));

const { accountLook, chosenLook, providerMarkName } = await import("../src/shared/provider-meta.ts");
const { accountIconBadgeHtml } = await import("../src/shared/account-chip.ts");
const { openEditAccountModal } = await import("../src/views/settings/subviews/accounts/edit-account-modal.ts");
const { metersHtml, planMeters, harnessMeters, creditMeters } = await import("../src/views/settings/subviews/accounts/account-meters.ts");
const { signInEndsWarning } = await import("../src/views/settings/subviews/accounts/wizard-logic.ts");

const base = { id: "a", label: "A", email: "", subscription_tier: "", config_dir: "", chrome_profile_dir: "", org_uuid: "", fleet_eligible: false };

describe("an account's look", () => {
  it("keeps what its owner picked, on every kind", () => {
    expect(accountLook({ kind: "subscription", icon: "rocket", colour: "#f472b6" })).toMatchObject({ icon: "ph ph-rocket", colour: "#f472b6" });
    expect(accountLook({ kind: "harness", harness: { provider: "codex" }, icon: "briefcase", colour: "#38bdf8" })).toMatchObject({ icon: "ph ph-briefcase", colour: "#38bdf8" });
    expect(accountLook({ kind: "endpoint", endpoint: { preset: "deepseek" }, icon: "crown", colour: "#fb7185" })).toMatchObject({ icon: "ph ph-crown", colour: "#fb7185" });
  });

  it("gives an account stored with no icon or colour its provider's look", () => {
    expect(accountLook({ kind: "subscription", icon: "", colour: "" })).toMatchObject({ icon: "ph ph-user", colour: "#d97757" });
    expect(accountLook({ icon: "", colour: "" })).toMatchObject({ icon: "ph ph-user" });
    expect(accountLook({ kind: "endpoint", endpoint: { preset: "kimi_code" }, icon: "", colour: "" })).toMatchObject({ icon: "ph-fill ph-moon-stars", colour: "#4ea1ff" });
    expect(accountLook({ kind: "harness", harness: { provider: "antigravity" }, icon: "", colour: "" })).toMatchObject({ icon: "ph ph-google-logo", colour: "#4285f4" });
  });

  it("reads the daemon's stamped look as not chosen", () => {
    expect(accountLook({ kind: "endpoint", endpoint: { preset: "openrouter" }, icon: "plug", colour: "#0ea5e9" })).toMatchObject({ icon: "ph-fill ph-shuffle", colour: "#9a7dfc" });
    expect(accountLook({ kind: "api_credit", icon: "key", colour: "#d97706" })).toMatchObject({ icon: "ph ph-key", colour: "#10b981" });
  });

  it("keeps a provider mark's own weight when it is the stored icon", () => {
    expect(accountLook({ kind: "endpoint", endpoint: { preset: "kimi_code" }, icon: "moon-stars", colour: "#4ea1ff" }).icon).toBe("ph-fill ph-moon-stars");
    expect(providerMarkName("kimi_code")).toBe("moon-stars");
    expect(providerMarkName("codex")).toBe("open-ai-logo");
  });

  it("draws the badge from the same look everywhere it appears", () => {
    expect(accountIconBadgeHtml({ kind: "harness", harness: { provider: "codex" }, icon: "rocket", colour: "#3ecf8e", label: "" }))
      .toBe('<span class="account-icon-badge" style="--acc:#3ecf8e"><i class="ph ph-rocket"></i></span>');
    expect(accountIconBadgeHtml({ kind: "api_credit", icon: "", colour: "", label: "" })).toContain('class="ph ph-key"');
  });

  it("starts the pickers on the look an account is drawn with", () => {
    expect(chosenLook({ kind: "subscription", icon: "", colour: "" })).toEqual({ icon: "user", colour: "#d97757" });
    expect(chosenLook({ kind: "endpoint", endpoint: { preset: "deepseek" }, icon: "plug", colour: "#0ea5e9" })).toEqual({ icon: "fish", colour: "#6f86ff" });
  });
});

describe("the edit modal on an old account", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("selects the provider's mark for a key account with the stamped look, and offers it first", () => {
    void openEditAccountModal({ ...base, kind: "endpoint", endpoint: { preset: "deepseek" }, icon: "plug", colour: "#0ea5e9" });
    const tiles = [...document.querySelectorAll(".icon-tile")];
    expect(tiles[0].dataset.icon).toBe("fish");
    expect(document.querySelector(".icon-tile.sel").dataset.icon).toBe("fish");
    // Only a Claude plan is fleet-eligible or bound to projects.
    expect(document.querySelector("#aem-fleet-eligible")).toBeNull();
    expect(document.querySelector(".aem-tabs")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });

  it("selects the plain user icon for a plan stored with none, keeping its own controls", () => {
    void openEditAccountModal({ ...base, kind: "subscription", icon: "", colour: "" });
    expect(document.querySelector(".icon-tile.sel").dataset.icon).toBe("user");
    expect(document.querySelector("#aem-fleet-eligible")).not.toBeNull();
    expect(document.querySelector(".aem-tabs")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
});

describe("usage meters", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");

  it("draws nothing while no figure was read, never a 0% bar", () => {
    expect(metersHtml(planMeters(undefined, now))).toBe("");
    expect(metersHtml(harnessMeters("codex", undefined, now))).toBe("");
    expect(metersHtml(creditMeters(undefined))).toBe("");
  });

  it("draws an empty titled track for the one window not read yet", () => {
    const html = metersHtml([{ label: "5h", pct: 20 }, { label: "week", pct: null }]);
    expect(html).toContain('style="--w:20%"');
    expect(html).toContain('<b class="is-unknown" title="Not read yet"></b>');
  });

  it("marks a full window and clamps its width", () => {
    expect(metersHtml([{ label: "5h", pct: 130 }])).toContain('class="is-full" style="--w:100%"');
  });

  it("drops the 5h window of a plan that has none", () => {
    const rec = { session_pct: 10, weekly_pct: 40, session_resets_at: null, weekly_resets_at: null, session_limited: false };
    expect(planMeters(rec, now).map((m) => m.label)).toEqual(["week"]);
  });
});

describe("sign-in warning", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const day = 86_400_000;

  it("stays quiet while the sign-in has more than three days left", () => {
    expect(signInEndsWarning(now + 3 * day + 60_000, now)).toBeNull();
    expect(signInEndsWarning(null, now)).toBeNull();
  });

  it("warns in days, then hours, then once it has ended", () => {
    expect(signInEndsWarning(now + 2 * day + 60_000, now)).toBe("Its sign-in ends in 2 days. Reauth from the menu.");
    expect(signInEndsWarning(now + 5 * 3_600_000, now)).toBe("Its sign-in ends in 5 hours. Reauth from the menu.");
    expect(signInEndsWarning(now - 1, now)).toBe("Its sign-in has ended. Reauth from the menu.");
  });
});
