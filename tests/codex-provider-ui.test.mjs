// @vitest-environment jsdom
// asserts: src/shared/account-chip.ts
// asserts: src/shared/provider-meta.ts
// asserts: src/shared/google-usage.ts
// asserts: src/shared/chat/provider-commands.ts
// asserts: src/shared/effort-presets.ts
// asserts: src/views/overlay/overlay-logic.ts

// Round C3: a ChatGPT (Codex) account is a harness account whose provider is "codex". Everything that
// told a harness account from a Claude one now also tells Codex from Google: the mark, the provider
// row, the usage reading, the dial and the slash provider. A Google account (provider "antigravity",
// or none on an older row) keeps every Google behaviour.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isCodexAccount, isGoogleAccount, isHarnessAccount, accountIconBadgeHtml } from "../src/shared/account-chip.ts";
import { PROVIDER_META, providerIdOf, accountLook } from "../src/shared/provider-meta.ts";
import { codexGroup, accountGroup, googleLine } from "../src/shared/google-usage.ts";
import { slashProviderOfAccount } from "../src/shared/chat/provider-commands.ts";
import { setCachedAccounts } from "../src/shared/accounts-cache.ts";
import { buildOverlayEntries, buildOverlayCodexRows, buildOverlayGoogleRows } from "../src/views/overlay/overlay-logic.ts";
import { modelsForAccount, effortsForAccount, openingModelForAccount } from "../src/shared/effort-presets.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const sub = { id: "acct-sub", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" };
// The marks the daemon stores on a new harness account (accounts/harness.rs).
const google = { id: "acct-google", label: "Google", icon: "google-logo", colour: "#4285f4", kind: "harness", harness: { provider: "antigravity" } };
const oldGoogle = { id: "acct-old", label: "Old Google", icon: "google-logo", colour: "#4285f4", kind: "harness" };
const codex = {
  id: "acct-codex", label: "ChatGPT", icon: "open-ai-logo", colour: "#10a37f", kind: "harness",
  harness: { provider: "codex", models: [{ id: "gpt-codex", label: "GPT Codex", efforts: ["low", "high", "xhigh"] }, { id: "gpt-mini", label: "GPT Mini", efforts: ["low"] }], default_model: "gpt-codex", tier: "Plus" },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const win = (label, used, resets = null, group = null) => ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group });
const read = (windows, over = {}) => ({
  account_id: "acct-codex", fetched_at: "2026-12-23T12:00:00Z", windows, balances: [], spend: null, available: null, error: null, source: "codex", ...over,
});
const CODEX_READ = read([win("5h limit", 32, "2026-12-23T14:06:00Z"), win("Weekly limit", 11, "2026-12-29T02:00:00Z")]);

describe("telling Codex from Google", () => {
  it("a harness account is Codex only when its provider says so; every other harness account is Google", () => {
    expect(isCodexAccount(codex)).toBe(true);
    expect(isGoogleAccount(codex)).toBe(false);
    expect(isGoogleAccount(google)).toBe(true);
    expect(isCodexAccount(google)).toBe(false);
    // A row from before the provider field was stored is Google's.
    expect(isGoogleAccount(oldGoogle)).toBe(true);
    expect(isCodexAccount(oldGoogle)).toBe(false);
    expect(isHarnessAccount(codex) && isHarnessAccount(google)).toBe(true);
  });

  it("a Claude account, an API-credit account and nothing are neither", () => {
    for (const a of [sub, { ...sub, kind: "api_credit" }, null, undefined]) {
      expect(isCodexAccount(a)).toBe(false);
      expect(isGoogleAccount(a)).toBe(false);
    }
  });

  it("the account badge wears OpenAI's mark for Codex and Google's for Google, until its owner picks another", () => {
    expect(accountIconBadgeHtml(codex)).toContain("ph-open-ai-logo");
    expect(accountIconBadgeHtml(google)).toContain("ph-google-logo");
    expect(accountIconBadgeHtml({ ...codex, icon: "" })).toContain("ph-open-ai-logo");
    expect(accountIconBadgeHtml({ ...google, icon: "rocket" })).toContain("ph-rocket");
    expect(accountIconBadgeHtml(sub)).toContain("ph-user");
  });
});

describe("provider look", () => {
  it("Codex is ChatGPT, subscription-billed, in OpenAI's green with OpenAI's mark", () => {
    expect(PROVIDER_META.codex).toMatchObject({ label: "ChatGPT", badge: "Subscription", colour: "#10a37f", icon: "ph ph-open-ai-logo" });
    expect(providerIdOf(codex)).toBe("codex");
    expect(providerIdOf(google)).toBe("google");
    expect(providerIdOf(sub)).toBe("claude");
    expect(accountLook(codex)).toEqual({ icon: "ph ph-open-ai-logo", colour: "#10a37f", badge: "Subscription" });
  });
});

describe("codexGroup", () => {
  it("reads one pair of windows by label, with no group needed", () => {
    const g = codexGroup(CODEX_READ, NOW);
    expect(g.name).toBe("ChatGPT");
    expect(g.five).toMatchObject({ pct: 32, resetIso: "2026-12-23T14:06:00Z" });
    expect(g.week).toMatchObject({ pct: 11, resetIso: "2026-12-29T02:00:00Z" });
  });

  it("no read, a failed read or no matching window is null, never 0%", () => {
    expect(codexGroup(undefined, NOW)).toBeNull();
    expect(codexGroup(read([win("5h limit", 32)], { error: "no network" }), NOW)).toBeNull();
    expect(codexGroup(read([]), NOW)).toBeNull();
    expect(codexGroup(read([win("Something else", 5)]), NOW)).toBeNull();
  });

  it("accountGroup picks Gemini's group for google and the one pair for codex", () => {
    const both = read([win("5h limit", 4, null, "Gemini Models"), win("Weekly limit", 9, null, "Gemini Models")]);
    expect(accountGroup("google", both, NOW).name).toBe("Gemini Models");
    expect(accountGroup("codex", CODEX_READ, NOW).name).toBe("ChatGPT");
  });

  it("the Settings line reads 5h, reset and week for Codex, and says Usage unknown with no read", () => {
    const line = googleLine(CODEX_READ, NOW, "codex");
    expect(line.text).toMatch(/^5h 32% · resets in .+ · week 11%$/);
    expect(googleLine(undefined, NOW, "codex").text).toBe("Usage unknown");
  });
});

describe("tray and phone dials", () => {
  const usageMap = { "acct-codex": CODEX_READ };

  it("a Codex account is its own entry kind, drawn after Claude's, with OpenAI's mark", () => {
    const entries = buildOverlayEntries([sub, google, codex], {}, {}, NOW, usageMap);
    expect(entries.map((e) => e.kind)).toEqual(["plan", "google", "codex"]);
    const c = entries.find((e) => e.kind === "codex");
    expect(c.row).toMatchObject({ id: "acct-codex", icon: "open-ai-logo", hasData: true });
    expect(c.row.session.pct).toBe(32);
    expect(c.row.weekly.pct).toBe(11);
  });

  it("the phone's Google rows never include a Codex account, and its Codex rows never include Google", () => {
    expect(buildOverlayGoogleRows([sub, google, codex, oldGoogle], usageMap, NOW).map((r) => r.id)).toEqual(["acct-google", "acct-old"]);
    expect(buildOverlayCodexRows([sub, google, codex], usageMap, NOW).map((r) => r.id)).toEqual(["acct-codex"]);
  });

  it("a Codex account with no read draws the empty dial", () => {
    const [row] = buildOverlayCodexRows([codex], {}, NOW);
    expect(row.hasData).toBe(false);
    expect(row.session.pct).toBeNull();
  });
});

describe("the chat's provider", () => {
  it("a chat on a Codex account runs Codex, on a Google account Google, otherwise Claude", () => {
    setCachedAccounts([sub, google, codex]);
    expect(slashProviderOfAccount("acct-codex")).toBe("codex");
    expect(slashProviderOfAccount("acct-google")).toBe("google");
    expect(slashProviderOfAccount("acct-sub")).toBe("claude");
    expect(slashProviderOfAccount(null)).toBe("claude");
  });

  it("the model and effort lists come from the account's own lists, never our ladder", () => {
    expect(modelsForAccount(codex, {})).toEqual(["gpt-codex", "gpt-mini"]);
    expect(effortsForAccount(codex, "gpt-codex")).toEqual(["low", "high", "xhigh"]);
    expect(effortsForAccount(codex, "gpt-mini")).toEqual(["low"]);
    expect(openingModelForAccount(codex)).toBe("gpt-codex");
  });
});
