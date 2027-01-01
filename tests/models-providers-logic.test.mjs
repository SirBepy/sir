// @vitest-environment jsdom

// Settings > Models & providers: the provider table, the role-kind table, the
// rule read/write helpers, the sheet's reducer, the models table's honesty about unset
// fields, the keyed list's motion hooks, and the Endpoint-kind sweep over the
// places that used to read "not API credit" as "has plan usage".

import { describe, it, expect, vi } from "vitest";

vi.mock("../src/shared/api.ts", () => ({ api: {} }));

const meta = await import("../src/shared/provider-meta.ts");
const kinds = await import("../src/shared/routing-kinds.ts");
const rules = await import("../src/shared/routing-rules.ts");
const sheet = await import("../src/views/settings/subviews/models-providers/role-sheet.ts");
const cards = await import("../src/views/settings/subviews/models-providers/role-cards.ts");
const table = await import("../src/views/settings/subviews/models-providers/models-table.ts");
const rows = await import("../src/views/settings/subviews/accounts/account-list-rows.ts");
const keyed = await import("../src/views/settings/subviews/models-providers/keyed-list.ts");
const modals = await import("../src/views/settings/subviews/models-providers/provider-modals.ts");
const chip = await import("../src/shared/account-chip.ts");
const overlay = await import("../src/views/overlay/overlay-logic.ts");
const picker = await import("../src/shared/change-account-modal.ts");

const SUB = { id: "s", label: "Claude personal", icon: "user", colour: "#8b5cf6", kind: "subscription", email: "j@x.com" };
const CREDIT = { id: "c", label: "API credit", icon: "user", colour: "#10b981", kind: "api_credit", email: "j@x.com" };
// Endpoint accounts carry the look the daemon stamps on a new one (accounts/endpoint.rs).
const KIMI = { id: "k", label: "Kimi Code", icon: "plug", colour: "#0ea5e9", kind: "endpoint", endpoint: { preset: "kimi_code", base_url: "https://api.kimi.ai/coding/", auth_style: "bearer", models: ["k3.1-pro", "kimi-for-coding"] } };
const OR = { id: "o", label: "OpenRouter", icon: "plug", colour: "#0ea5e9", kind: "endpoint", endpoint: { preset: "openrouter", base_url: "https://openrouter.ai/api", auth_style: "bearer", models: [] } };
const ACCOUNTS = [SUB, CREDIT, KIMI, OR];
const CTX = { accounts: ACCOUNTS, claudeModels: ["haiku", "sonnet", "opus", "fable"] };

describe("provider meta", () => {
  it("names every provider's badge", () => {
    expect(meta.PROVIDER_META.claude.badge).toBe("Subscription");
    expect(meta.PROVIDER_META.kimi_code.badge).toBe("Subscription");
    expect(meta.PROVIDER_META.deepseek.badge).toBe("Pay per token");
    expect(meta.PROVIDER_META.openrouter.badge).toBe("Pay per token");
    expect(meta.PROVIDER_META.api_credit.badge).toBe("Included credit");
  });

  it("resolves an account to its provider, a missing kind being a subscription", () => {
    expect(meta.providerIdOf({})).toBe("claude");
    expect(meta.providerIdOf(CREDIT)).toBe("api_credit");
    expect(meta.providerIdOf(KIMI)).toBe("kimi_code");
    expect(meta.providerIdOf({ kind: "endpoint" })).toBe("custom");
  });

  it("keeps a Claude plan's own icon and colour but draws an endpoint from the table", () => {
    expect(meta.accountLook(SUB)).toEqual({ icon: "ph ph-user", colour: "#8b5cf6", badge: "Subscription" });
    expect(meta.accountLook(KIMI).colour).toBe(meta.PROVIDER_META.kimi_code.colour);
    expect(meta.accountLook(KIMI).icon).toBe("ph-fill ph-moon-stars");
  });

  it("prefills each preset with its URL, auth style and models", () => {
    expect(meta.ENDPOINT_PRESETS.kimi_code).toEqual({ baseUrl: "https://api.kimi.ai/coding/", authStyle: "bearer", models: ["k3.1-pro", "kimi-for-coding"] });
    expect(meta.ENDPOINT_PRESETS.deepseek.baseUrl).toBe("https://api.deepseek.com/anthropic");
    expect(meta.ENDPOINT_PRESETS.openrouter.models).toEqual([]);
  });
});

describe("routing kinds", () => {
  it("lists the thirteen kinds the daemon knows, with the board's icons", () => {
    expect(kinds.ROUTING_KINDS.map((k) => k.id)).toEqual(["main_chat", "new_chat", "talk", "plan", "build", "review", "release", "fix", "gate", "test", "triage", "research", "errand"]);
    const icon = (id) => kinds.routingKind(id).icon;
    expect(icon("main_chat")).toBe("ph ph-chat-circle-dots");
    expect(icon("fix")).toBe("ph ph-bandaids");
    expect(icon("gate")).toBe("ph ph-git-merge");
    expect(icon("errand")).toBe("ph ph-briefcase");
  });

  it("only jobs can be flexed by the main chat", () => {
    expect(kinds.isJobKind("build")).toBe(true);
    expect(kinds.isJobKind("main_chat")).toBe(false);
    expect(kinds.isJobKind("new_chat")).toBe(false);
  });
});

describe("rule read and write", () => {
  it("sets a rule without touching its input and drops empty fields", () => {
    const before = { groups: { personal: { plan: { model: "opus" } } } };
    const after = rules.writeRule(before, "personal", "build", { account_id: "k", model: "", effort: undefined });
    expect(after.groups.personal.build).toEqual({ account_id: "k" });
    expect(after.groups.personal.plan).toEqual({ model: "opus" });
    expect(before.groups.personal.build).toBeUndefined();
  });

  it("removes a rule on null or when nothing is left", () => {
    const base = { groups: { client: { build: { model: "sonnet" } } } };
    expect(rules.readRule(rules.writeRule(base, "client", "build", null), "client", "build")).toBeUndefined();
    expect(rules.readRule(rules.writeRule(base, "client", "build", { model: "" }), "client", "build")).toBeUndefined();
  });

  it("creates the group on first write and reads an absent routing as no rule", () => {
    expect(rules.writeRule(undefined, "personal", "fix", { effort: "low" }).groups.personal.fix).toEqual({ effort: "low" });
    expect(rules.readRule(undefined, "personal", "fix")).toBeUndefined();
  });

  it("keeps a range that is switched on even when every bound is empty", () => {
    expect(rules.normalizeRule({ range: {} })).toEqual({ range: {} });
  });

  it("reads an unset payment group as personal", () => {
    expect(rules.projectGroup({})).toBe("personal");
    expect(rules.projectGroup({ payment_group: "client" })).toBe("client");
  });

  it("fills effort bars out of the account's own ladder, none for default or an off-ladder value", () => {
    expect(rules.effortFill(undefined, SUB)).toEqual({ filled: 0, of: 0 });
    expect(rules.effortFill("low", SUB)).toEqual({ filled: 1, of: 5 });
    expect(rules.effortFill("max", SUB)).toEqual({ filled: 5, of: 5 });
    expect(rules.effortFill("high", undefined)).toEqual({ filled: 3, of: 5 });
    // An endpoint offers three levels, so its top one is a full row of bars, never 3 of 5.
    expect(rules.effortFill("high", KIMI)).toEqual({ filled: 3, of: 3 });
    expect(rules.effortFill("low", KIMI)).toEqual({ filled: 1, of: 3 });
    // "max" is not a rung of an endpoint's ladder: label only.
    expect(rules.effortFill("max", KIMI)).toEqual({ filled: 0, of: 0 });
  });

  it("offers Claude families on a Claude or default account and the list on an endpoint", () => {
    expect(rules.modelChoices(SUB, CTX.claudeModels)).toEqual(["haiku", "sonnet", "opus", "fable"]);
    expect(rules.modelChoices(undefined, CTX.claudeModels)).toEqual(["haiku", "sonnet", "opus", "fable"]);
    expect(rules.modelChoices(KIMI)).toEqual(["k3.1-pro", "kimi-for-coding"]);
    expect(rules.effortChoices(KIMI)).toEqual(["low", "medium", "high"]);
  });

  it("validates a free-text model id like the daemon", () => {
    expect(rules.isValidEndpointModelId("my/model:7b")).toBe(true);
    expect(rules.isValidEndpointModelId("-flag")).toBe(false);
    expect(rules.isValidEndpointModelId("has space")).toBe(false);
    expect(rules.isValidEndpointModelId("a".repeat(129))).toBe(false);
  });

  it("drops what the new account cannot serve when the account changes", () => {
    const rule = { account_id: "s", model: "opus", effort: "xhigh", range: { min_model: "sonnet" }, fallback: { kind: "account", account_id: "k" } };
    const next = rules.withAccount(rule, "k", KIMI, CTX.claudeModels);
    expect(next).toEqual({ account_id: "k" });
    const keep = rules.withAccount({ account_id: "s", model: "sonnet", effort: "low" }, "s", SUB, CTX.claudeModels);
    expect(keep).toEqual({ account_id: "s", model: "sonnet", effort: "low" });
  });

  it("starts a range from everything the account offers", () => {
    expect(rules.fullRange(SUB, CTX.claudeModels)).toEqual({ min_model: "haiku", max_model: "fable", min_effort: "low", max_effort: "max" });
    expect(rules.fullRange(KIMI)).toEqual({ min_model: "k3.1-pro", max_model: "kimi-for-coding", min_effort: "low", max_effort: "high" });
    expect(rules.fullRange(OR)).toEqual({ min_effort: "low", max_effort: "high" });
  });

  it("round-trips the fallback select value", () => {
    expect(rules.parseFallback("wait")).toEqual({ kind: "wait" });
    expect(rules.parseFallback("account:k")).toEqual({ kind: "account", account_id: "k" });
    expect(rules.parseFallback("")).toBeUndefined();
    expect(rules.fallbackValue({ kind: "account", account_id: "k" })).toBe("account:k");
    expect(rules.fallbackValue(undefined)).toBe("");
  });
});

describe("Every job strip", () => {
  const JOBS = ["talk", "plan", "build", "review", "release", "fix", "gate", "test", "triage", "research", "errand"];
  const MODELS4 = CTX.claudeModels;

  it("sets one model and effort on all eleven jobs and writes a rule for a job that had none", () => {
    const res = rules.applyToKinds({ groups: { personal: {} } }, "personal", JOBS, { model: "opus", effort: "high" }, ACCOUNTS, MODELS4);
    expect(res.applied).toEqual(JOBS);
    expect(res.skipped).toEqual([]);
    for (const k of JOBS) expect(res.routing.groups.personal[k]).toEqual({ model: "opus", effort: "high" });
  });

  it("keeps the account, fallback and range of a rule and moves only the two fields", () => {
    const before = { groups: { personal: { plan: { account_id: "s", model: "sonnet", effort: "low", fallback: { kind: "wait" }, range: { min_model: "haiku", max_model: "opus" } } } } };
    const res = rules.applyToKinds(before, "personal", JOBS, { model: "opus", effort: "high" }, ACCOUNTS, MODELS4);
    expect(res.routing.groups.personal.plan).toEqual({ account_id: "s", model: "opus", effort: "high", fallback: { kind: "wait" }, range: { min_model: "haiku", max_model: "opus" } });
    expect(before.groups.personal.plan.model).toBe("sonnet");
  });

  it("a field left out keeps each rule's own value, and a patch with nothing leaves no rule behind", () => {
    const before = { groups: { client: { build: { model: "haiku", effort: "low" } } } };
    const effortOnly = rules.applyToKinds(before, "client", ["build", "fix"], { effort: "max" }, ACCOUNTS, MODELS4);
    expect(effortOnly.routing.groups.client.build).toEqual({ model: "haiku", effort: "max" });
    expect(effortOnly.routing.groups.client.fix).toEqual({ effort: "max" });
    const nothing = rules.applyToKinds(before, "client", ["fix"], {}, ACCOUNTS, MODELS4);
    expect(nothing.routing.groups.client.fix).toBeUndefined();
  });

  it("touches only the named group and kinds, so a chat kind and the other group keep their rules", () => {
    const before = { groups: { personal: { main_chat: { model: "haiku" } }, client: { build: { model: "haiku" } } } };
    const res = rules.applyToKinds(before, "personal", JOBS, { model: "opus" }, ACCOUNTS, MODELS4);
    expect(res.routing.groups.personal.main_chat).toEqual({ model: "haiku" });
    expect(res.routing.groups.client).toEqual({ build: { model: "haiku" } });
  });

  it("skips a field the rule's own Endpoint account cannot serve, and says which kinds", () => {
    const before = { groups: { personal: { build: { account_id: "k", model: "k3.1-pro", effort: "low" } } } };
    const res = rules.applyToKinds(before, "personal", ["build", "plan"], { model: "opus", effort: "high" }, ACCOUNTS, MODELS4);
    expect(res.skipped).toEqual(["build"]);
    expect(res.applied).toEqual(["plan"]);
    // The model is not on Kimi, the effort is: the rule keeps its model and takes the effort.
    expect(res.routing.groups.personal.build).toEqual({ account_id: "k", model: "k3.1-pro", effort: "high" });
    const max = rules.applyToKinds(before, "personal", ["build"], { effort: "max" }, ACCOUNTS, MODELS4);
    expect(max.skipped).toEqual(["build"]);
    expect(max.routing.groups.personal.build).toEqual({ account_id: "k", model: "k3.1-pro", effort: "low" });
  });

  it("reads the stored shapes older builds wrote: no routing, no groups key, a rule that is a bare account", () => {
    expect(rules.applyToKinds(undefined, "personal", ["fix"], { model: "opus" }, ACCOUNTS, MODELS4).routing.groups.personal.fix).toEqual({ model: "opus" });
    expect(rules.applyToKinds({}, "client", ["fix"], { effort: "high" }, ACCOUNTS, MODELS4).routing.groups.client.fix).toEqual({ effort: "high" });
    // The daemon writes an unset field as null: a rule saved by Rust reads as `{ account_id: null, model: "opus", fallback: null, range: null }`.
    const rust = { groups: { personal: { build: { account_id: null, model: "opus", effort: "high", fallback: null, range: null } } } };
    expect(rules.applyToKinds(rust, "personal", ["build", "fix"], { model: "sonnet", effort: "low" }, ACCOUNTS, MODELS4).routing.groups.personal)
      .toEqual({ build: { model: "sonnet", effort: "low" }, fix: { model: "sonnet", effort: "low" } });
    const old = { groups: { personal: { fix: { account_id: "gone" } } } };
    expect(rules.applyToKinds(old, "personal", ["fix"], { model: "opus", effort: "high" }, ACCOUNTS, MODELS4).routing.groups.personal.fix).toEqual({ account_id: "gone", model: "opus", effort: "high" });
  });

  it("reset drops only model and effort, removes a rule left empty and leaves chats and the other group alone", () => {
    const before = { groups: { personal: {
      build: { account_id: "s", model: "opus", effort: "high", fallback: { kind: "wait" } },
      fix: { model: "opus", effort: "high" },
      main_chat: { model: "opus", effort: "high" },
    }, client: { fix: { model: "haiku" } } } };
    const res = rules.resetKinds(before, "personal", JOBS);
    expect(res.groups.personal.build).toEqual({ account_id: "s", fallback: { kind: "wait" } });
    expect(res.groups.personal.fix).toBeUndefined();
    expect(res.groups.personal.main_chat).toEqual({ model: "opus", effort: "high" });
    expect(res.groups.client.fix).toEqual({ model: "haiku" });
    expect(before.groups.personal.fix).toEqual({ model: "opus", effort: "high" });
    expect(rules.resetKinds(undefined, "personal", JOBS)).toEqual({ groups: { personal: {} } });
  });

  it("undo puts the group's job rules back, even the ones the write created", () => {
    const before = { groups: { personal: { build: { account_id: "s", model: "sonnet" }, main_chat: { model: "haiku" } } } };
    const after = rules.applyToKinds(before, "personal", JOBS, { model: "opus", effort: "high" }, ACCOUNTS, MODELS4).routing;
    const undone = rules.restoreKinds(after, "personal", JOBS, before);
    expect(undone.groups.personal).toEqual({ build: { account_id: "s", model: "sonnet" }, main_chat: { model: "haiku" } });
    // A chat rule edited after the write is not rolled back.
    const edited = rules.writeRule(after, "personal", "main_chat", { model: "fable" });
    expect(rules.restoreKinds(edited, "personal", JOBS, before).groups.personal.main_chat).toEqual({ model: "fable" });
  });

  it("draws one strip per call with the Claude models, a Keep each choice and a dim button", async () => {
    const strip = await import("../src/views/settings/subviews/models-providers/bulk-strip.ts");
    expect(strip.JOB_KIND_IDS).toEqual(JOBS);
    const html = strip.bulkStripHtml("client", MODELS4);
    expect(html).toContain('id="mp-bulk-model-client"');
    expect(html).toContain('id="mp-bulk-effort-client"');
    expect(html).toContain("Opus (level 3 of 4)");
    expect(html).toContain(">Keep each<");
    expect(html).toMatch(/id="mp-bulk-go-client" disabled>Set all 11</);
    expect(strip.bulkResultText({ model: "opus", effort: "high" }, JOBS.slice(1), ["talk"])).toBe("Opus, high set on 10 of 11 jobs. Talk keeps what their account does not offer.");
    expect(strip.bulkResultText({ model: "opus" }, JOBS.slice(2), ["talk", "plan"])).toContain("Talk, Plan keep what");
    expect(strip.bulkResultText({ effort: "high" }, JOBS, [])).toBe("high set on 11 of 11 jobs.");
  });
});

describe("role sheet reducer", () => {
  it("setting a model, an effort and a fallback each edits one field", () => {
    let r = {};
    r = sheet.applySheetChange(r, "sh-acc", "k", false, CTX).rule;
    r = sheet.applySheetChange(r, "sh-model", "k3.1-pro", false, CTX).rule;
    r = sheet.applySheetChange(r, "sh-eff", "high", false, CTX).rule;
    r = sheet.applySheetChange(r, "sh-then", "wait", false, CTX).rule;
    expect(r).toEqual({ account_id: "k", model: "k3.1-pro", effort: "high", fallback: { kind: "wait" } });
    r = sheet.applySheetChange(r, "sh-model", "", false, CTX).rule;
    expect(r.model).toBeUndefined();
  });

  it("an account change asks for a redraw", () => {
    expect(sheet.applySheetChange({}, "sh-acc", "s", false, CTX).redraw).toBe(true);
  });

  it("Other model id opens the field without saving, a valid id saves, a bad one reports", () => {
    const base = { account_id: "k" };
    expect(sheet.applySheetChange(base, "sh-model", sheet.OTHER_MODEL, false, CTX)).toEqual({ rule: base, otherOpen: true });
    expect(sheet.applySheetChange(base, "sh-model-other", " my-model ", false, CTX).rule.model).toBe("my-model");
    const bad = sheet.applySheetChange(base, "sh-model-other", "-x", false, CTX);
    expect(bad.modelError).toBeTruthy();
    expect(bad.rule).toBe(base);
  });

  it("the switch writes the full range and clears it", () => {
    const on = sheet.applySheetChange({ account_id: "s" }, "sh-flex", "on", true, CTX).rule;
    expect(on.range).toEqual({ min_model: "haiku", max_model: "fable", min_effort: "low", max_effort: "max" });
    const moved = sheet.applySheetChange(on, "sh-mnM", "sonnet", false, CTX).rule;
    expect(moved.range.min_model).toBe("sonnet");
    expect(moved.range.max_model).toBe("fable");
    expect(sheet.applySheetChange(moved, "sh-flex", "on", false, CTX).rule.range).toBeUndefined();
  });

  it("never mutates the rule it is given", () => {
    const r = Object.freeze({ account_id: "s", model: "opus" });
    expect(() => sheet.applySheetChange(r, "sh-eff", "low", false, CTX)).not.toThrow();
    expect(() => sheet.applySheetChange(r, "sh-acc", "k", false, CTX)).not.toThrow();
  });

  it("the body shows range controls only for a job, and Other only on an endpoint", () => {
    const job = sheet.sheetBodyHtml("build", { account_id: "k" }, CTX, false);
    const chat = sheet.sheetBodyHtml("main_chat", { account_id: "s" }, CTX, false);
    expect(job).toContain('id="sh-flex"');
    expect(chat).not.toContain('id="sh-flex"');
    expect(job).toContain("Other model id...");
    expect(chat).not.toContain("Other model id...");
    expect(chat).not.toContain(">Use Claude personal<");
    expect(job).not.toContain("coming soon");
    expect(job).toContain("When the account hits its limit");
  });

  it("an id off the endpoint's list reads as Other with the id in the field", () => {
    const html = sheet.sheetBodyHtml("build", { account_id: "k", model: "custom-7b" }, CTX, false);
    expect(html).toContain(`value="custom-7b"`);
    expect(html).toMatch(/<option value="__other__" selected>/);
  });

  it("API credit is never offered to a rule", () => {
    expect(sheet.sheetBodyHtml("build", {}, CTX, false)).not.toContain("API credit");
  });
});

describe("the models table says Default honestly", () => {
  const TCTX = { ...CTX, newChat: { model: "sonnet", effort: "high" } };
  const row = (kind, rule, ctx = TCTX) => table.tableRowHtml(kinds.routingKind(kind), rule, ctx);
  // The selected option's label in a row's account, model or effort dropdown.
  const picked = (html, cell) => html.match(new RegExp(`data-cell="${cell}"[^>]*>(?:<option[^>]*>[^<]*</option>)*?<option value="[^"]*" selected>([^<]*)</option>`))?.[1];
  const bars = (html) => [(html.match(/<i class="f"><\/i>/g) ?? []).length, (html.match(/<i class="(f)?"><\/i>/g) ?? []).length];

  it("a kind with no rule reads Default in every cell and invents no value", () => {
    const v = cards.ruleView(undefined, ACCOUNTS);
    expect(v.isDefault).toBe(true);
    const html = row("build", undefined);
    expect(picked(html, "account")).toBe("Same as main chat");
    expect(picked(html, "model")).toBe("Default model");
    expect(picked(html, "effort")).toBe("Default effort");
    expect((html.match(/is-dflt/g) ?? []).length).toBe(3);
    expect(html).not.toContain("mp-then");
    expect(html).not.toContain("mp-pips");
  });

  it("the limit fallback and flexible flag are chips under the row, not a column", () => {
    const wait = row("plan", { account_id: "s", model: "opus", effort: "high", fallback: { kind: "wait" } });
    expect(wait).toContain('<span class="mp-chip-row"><span class="mp-then" title="At its limit: wait"><i class="ph ph-hourglass-medium"></i>Waits at limit</span>');
    expect(row("plan", { account_id: "s", model: "opus", fallback: { kind: "account", account_id: "k" } })).toContain(">Then Kimi Code</span>");
    const flex = row("plan", { account_id: "s", model: "opus", range: { min_model: "sonnet", max_model: "opus" } });
    expect(flex).toContain("Main chat can adjust</span>");
    expect(flex).toContain('title="The main chat may change this when it starts a sub: model Sonnet to Opus."');
    expect(flex).not.toContain("Waits at limit");
    // No fallback set and not flexible: nothing to say.
    expect(row("plan", { account_id: "s", model: "opus" })).not.toContain("mp-chip-row");
  });

  it("a set cell shows its value, and the row's caret opens the rest", () => {
    const html = row("plan", { account_id: "s", model: "opus", effort: "high" });
    expect(picked(html, "account")).toBe("Claude personal");
    expect(picked(html, "model")).toBe("Opus");
    expect(picked(html, "effort")).toBe("High");
    expect(html).not.toContain("is-dflt");
    expect(html).toContain('class="icon-btn-sq mp-row-go" data-kind="plan"');
  });

  it("the role sheet's summary and model picker name a Claude model's level, an Endpoint model none", () => {
    const opus = sheet.summaryHtml({ account_id: "s", model: "opus", effort: "high" }, CTX, "plan");
    expect(opus).toContain(">level 3/4</span>");
    expect(opus).toContain("Opus is level 3 of 4");
    expect(sheet.summaryHtml({ account_id: "s", model: "haiku" }, CTX, "plan")).toContain("1/4</span>");
    expect(sheet.summaryHtml({ account_id: "k", model: "k3.1-pro" }, CTX, "plan")).not.toContain("mp-lvl");
    expect(sheet.summaryHtml({ account_id: "s" }, CTX, "plan")).not.toContain("mp-lvl");
    expect(sheet.sheetBodyHtml("plan", { account_id: "s" }, CTX, false)).toContain("Opus (level 3 of 4)");
  });

  it("a chat row on Default names Settings' default account, model and effort", () => {
    const def = cards.defaultSpec({ default_account_id: "s", defaultModel: "claude-opus-4-8", defaultEffort: "xhigh" }, ACCOUNTS);
    expect(def.chat.account?.id).toBe("s");
    expect(def.chat.model).toBe("opus");
    expect(def.chat.effort).toBe("xhigh");
    const html = row("main_chat", undefined, { ...TCTX, defaults: def });
    expect(picked(html, "account")).toBe("Claude personal (default)");
    expect(picked(html, "model")).toBe("Opus (default)");
    expect(picked(html, "effort")).toBe("Xhigh (default)");
    expect(bars(html)).toEqual([4, 5]);
    // The badge is the default account's, since that is what the row runs on.
    expect(html).toContain('style="--acc:#8b5cf6"');
    // A kind with a rule of its own shows the rule.
    expect(picked(row("main_chat", { account_id: "k", model: "k3.1-pro", effort: "high" }, { ...TCTX, defaults: def }), "model")).toBe("k3.1-pro");
  });

  it("the New chat row's model and effort are Settings' defaultModel and defaultEffort, never its rule's", () => {
    const ctx = { ...TCTX, newChat: { model: "opus", effort: "xhigh" } };
    // An old-shape new_chat rule may still carry a model and effort: the row reads the app-wide default instead.
    const html = row("new_chat", { account_id: "s", model: "haiku", effort: "low" }, ctx);
    expect(picked(html, "account")).toBe("Claude personal");
    expect(picked(html, "model")).toBe("Opus");
    expect(picked(html, "effort")).toBe("Xhigh");
    expect(html).not.toContain("is-dflt");
    expect(html).not.toContain("(default)</option>");
    expect(bars(html)).toEqual([4, 5]);
    // A default model the offered list dropped stays selectable, as Chat defaults kept it.
    const custom = row("new_chat", undefined, { ...TCTX, newChat: { model: "claude-x-9", effort: "high" } });
    expect(custom).toContain('<option value="claude-x-9" selected>');
  });

  it("a sub's job row on Default shows the tier default, never Settings' chat default", () => {
    const def = cards.defaultSpec({ default_account_id: "s", defaultModel: "claude-opus-4-8", defaultEffort: "max" }, ACCOUNTS);
    const build = row("build", undefined, { ...TCTX, defaults: def });
    expect(picked(build, "account")).toBe("Same as main chat");
    expect(picked(build, "model")).toBe("Sonnet (default)");
    expect(picked(build, "effort")).toBe("Medium (default)");
    expect(build).toContain("mp-ab is-none");
    expect(picked(row("gate", undefined, { ...TCTX, defaults: def }), "effort")).toBe("High (default)");
    // On an Endpoint account the job runs that account's own model, so the row names no Claude model.
    expect(picked(row("build", { account_id: "k" }, { ...TCTX, defaults: def }), "model")).toBe("Default model");
  });

  it("names Settings' fallback model when none is set, and never a model id for an Endpoint default account", () => {
    const none = cards.defaultSpec({}, ACCOUNTS);
    expect(none.chat.account).toBeNull();
    expect(none.chat.model).toBe("sonnet");
    expect(picked(row("main_chat", undefined, { ...TCTX, defaults: none }), "account")).toBe("Default account");
    const kimi = cards.defaultSpec({ default_account_id: "k", defaultEffort: "high" }, ACCOUNTS);
    const html = row("main_chat", undefined, { ...TCTX, defaults: kimi });
    expect(picked(html, "account")).toBe("Kimi Code (default)");
    expect(picked(html, "model")).toBe("Default model");
    expect(bars(html)).toEqual([3, 3]);
    expect(sheet.summaryHtml(undefined, { ...CTX, defaults: kimi }, "main_chat")).toContain("Default · Kimi Code");
    expect(sheet.summaryHtml(undefined, { ...CTX, defaults: kimi }, "build")).toContain("its main chat");
  });

  it("draws every bar at the highest level the account offers, and none when there is no ladder position", () => {
    expect(bars(row("build", { account_id: "k", effort: "high" }))).toEqual([3, 3]);
    expect(bars(row("build", { account_id: "s", effort: "max" }))).toEqual([5, 5]);
    expect(bars(row("build", { account_id: "s", effort: "high" }))).toEqual([3, 5]);
    expect(row("build", { account_id: "s", model: "opus" })).not.toContain("mp-pips");
  });

  it("an Endpoint row offers that account's models and its three efforts, and a typed id shows as itself", () => {
    const html = row("build", { account_id: "k", model: "custom-7b" });
    expect(html).toContain('<option value="k3.1-pro">k3.1-pro</option>');
    expect(html).not.toContain('<option value="opus">');
    expect(picked(html, "model")).toBe("custom-7b");
    expect(html).not.toContain('<option value="max">');
  });

  it("a rule naming a removed account says so", () => {
    expect(picked(row("plan", { account_id: "gone" }), "account")).toBe("Removed account");
    expect(cards.ruleView({ account_id: "k", model: "k3.1-pro" }, ACCOUNTS).modelText).toBe("k3.1-pro");
  });

  it("the limit line follows the stored fallback", () => {
    expect(cards.ruleView({ fallback: { kind: "wait" } }, ACCOUNTS).fallbackText).toBe("At its limit: wait");
    expect(cards.ruleView({ fallback: { kind: "account", account_id: "s" } }, ACCOUNTS).fallbackText).toBe("At its limit: Claude personal");
    expect(cards.ruleView({ model: "opus" }, ACCOUNTS).fallbackText).toBe("At its limit: not set");
  });

  it("API credit is never offered to a row", () => {
    expect(row("build", undefined)).not.toContain("API credit");
  });

  it("escapes a label so an account name never becomes markup", () => {
    const html = row("plan", { account_id: "x" }, { ...TCTX, accounts: [{ ...SUB, id: "x", label: "<img src=x>" }] });
    expect(html).not.toContain("<img");
    expect(rows.accountListRowHtml({ ...SUB, label: "<b>x</b>" }, { defaultAccountId: null })).not.toContain("<b>x</b>");
  });

  it("draws one row per kind, in two groups, and the same rows as quiet bars while loading", () => {
    const html = table.modelsTableHtml("personal", undefined, TCTX);
    expect((html.match(/class="mp-tr"/g) ?? []).length).toBe(13);
    expect(html).toContain("Chats you talk to");
    expect(html).toContain("Jobs subs do");
    const loading = table.modelsTableLoadingHtml();
    expect((loading.match(/class="mp-tr is-loading"/g) ?? []).length).toBe(13);
    expect((loading.match(/v-skeleton/g) ?? []).length).toBe(39);
    expect(loading).toContain("<b>Main chat</b>");
  });

  it("on the phone only the account dropdown is disabled (model and effort are live) and no caret opens the sheet", () => {
    const html = row("plan", { account_id: "s", fallback: { kind: "wait" } }, { ...TCTX, remote: true });
    const disabled = [...html.matchAll(/<cc-select aria-label="([^"]*)" disabled/g)].map((m) => m[1]);
    expect(disabled).toHaveLength(1);
    expect(disabled[0]).toMatch(/account$/);
    expect(html).not.toContain("mp-row-go");
    expect(html).toContain("Waits at limit");
  });
});

describe("the New chat sheet", () => {
  it("offers no model or effort of its own and its summary reads Settings' new-chat default", () => {
    const ctx = { ...CTX, newChat: { model: "opus", effort: "xhigh" } };
    const body = sheet.sheetBodyHtml("new_chat", { account_id: "s", model: "haiku" }, ctx, false);
    expect(body).not.toContain('id="sh-model"');
    expect(body).not.toContain('id="sh-eff"');
    expect(body).toContain('id="sh-acc"');
    expect(body).toContain('id="sh-then"');
    expect(sheet.summaryHtml({ account_id: "s", model: "haiku" }, ctx, "new_chat")).toContain("<b>Opus<span");
    // Every other kind keeps them.
    expect(sheet.sheetBodyHtml("main_chat", {}, ctx, false)).toContain('id="sh-model"');
  });
});

describe("account rows", () => {
  const row = (a) => rows.accountListRowHtml(a, { defaultAccountId: null });

  it("offers Replace API key on a key account and Reauth on a plan", () => {
    expect(row(KIMI)).toContain('data-act="key"');
    expect(row(KIMI)).not.toContain("acc-menu-reauth");
    expect(row(SUB)).toContain("acc-menu-reauth");
    expect(row(CREDIT)).toContain("acc-menu-replace-key");
  });

  it("names the company and host of an endpoint", () => {
    const line = (a) => {
      const host = document.createElement("div");
      host.innerHTML = row(a);
      return host.querySelector(".acc-sub").textContent;
    };
    expect(line(KIMI)).toBe("Kimi Code · api.kimi.ai");
    expect(line(OR)).toBe("OpenRouter · openrouter.ai");
  });
});

describe("keyed list", () => {
  const mk = () => document.createElement("div");
  const item = (key, text = key) => ({ key, html: `<div class="r">${text}</div>` });

  it("leaves an unchanged row alone, enters a new one folded and replaces a changed one in place", () => {
    const host = mk();
    keyed.patchKeyedList(host, [item("a"), item("b")], {}, false);
    const [a, b] = Array.from(host.children);
    expect(a.classList.contains("is-entering")).toBe(false);
    keyed.patchKeyedList(host, [item("a"), item("b", "B2"), item("c")]);
    expect(host.children[0]).toBe(a);
    expect(host.children[1]).toBe(b);
    expect(b.textContent).toBe("B2");
    expect(host.children[2].classList.contains("is-entering")).toBe(true);
  });

  it("marks a removed row leaving, keeps it in place and drops it when the transition ends", () => {
    vi.useFakeTimers();
    const host = mk();
    keyed.patchKeyedList(host, [item("a"), item("b")], {}, false);
    const [a, b] = Array.from(host.children);
    keyed.patchKeyedList(host, [item("b")]);
    expect(a.classList.contains("is-leaving")).toBe(true);
    expect(a.parentNode).toBe(host);
    a.dispatchEvent(new Event("transitionend"));
    expect(a.parentNode).toBeNull();
    expect(host.children[0]).toBe(b);
    vi.useRealTimers();
  });

  it("falls back to a timer when no transition ever ends", () => {
    vi.useFakeTimers();
    const host = mk();
    keyed.patchKeyedList(host, [item("a")], {}, false);
    const a = host.children[0];
    keyed.patchKeyedList(host, []);
    vi.advanceTimersByTime(500);
    expect(a.parentNode).toBeNull();
    vi.useRealTimers();
  });

  it("reorders to the new order and runs the wiring hooks for new and replaced rows only", () => {
    const host = mk();
    const wired = [];
    const gone = [];
    const hooks = { onRow: (r) => wired.push(r.textContent), onGone: (r) => gone.push(r.textContent) };
    keyed.patchKeyedList(host, [item("a"), item("b")], hooks, false);
    expect(wired).toEqual(["a", "b"]);
    keyed.patchKeyedList(host, [item("b"), item("a"), item("c", "C")], hooks);
    expect(Array.from(host.children).map((c) => c.dataset.key)).toEqual(["b", "a", "c"]);
    expect(wired).toEqual(["a", "b", "C"]);
    keyed.patchKeyedList(host, [item("b"), item("a"), item("c", "C2")], hooks);
    expect(gone).toEqual(["C"]);
  });
});

describe("model id parsing", () => {
  it("splits on commas and newlines, trims and de-duplicates", () => {
    expect(modals.parseModelIds("big, small,\n big ,, tiny")).toEqual(["big", "small", "tiny"]);
    expect(modals.parseModelIds("")).toEqual([]);
  });

  it("names the first id the CLI could read as a flag or choke on", () => {
    expect(modals.firstBadModelId(["ok", "-x", "also bad"])).toBe("-x");
    expect(modals.firstBadModelId(["a/b:c", "d[1m]"])).toBeNull();
  });
});

describe("Endpoint kind sweep", () => {
  it("only a plan account has plan usage and a plan to switch to", () => {
    expect(chip.isPlanAccount(SUB)).toBe(true);
    expect(chip.isPlanAccount({})).toBe(true);
    expect(chip.isPlanAccount(CREDIT)).toBe(false);
    expect(chip.isPlanAccount(KIMI)).toBe(false);
    expect(chip.isEndpointAccount(KIMI)).toBe(true);
    expect(chip.linkedPlanAccount({ email: "j@x.com" }, [KIMI, SUB])).toBe(SUB);
  });

  it("an endpoint account gets no overlay dial and no phone dial", () => {
    expect(overlay.buildOverlayRows(ACCOUNTS, {}).map((r) => r.id ?? r.accountId)).toHaveLength(1);
    const entries = overlay.buildOverlayEntries(ACCOUNTS, {}, {});
    expect(entries.map((e) => e.kind)).toEqual(["plan", "credit"]);
  });

  it("the account picker lists endpoints under their own label, with no limit slot", () => {
    const html = picker.renderAccountListBodyHtml(ACCOUNTS, "s", { usage: {}, credit: {} });
    expect(html).toContain("Other providers");
    expect(html).toContain("Kimi Code");
    expect(picker.limitSlotHtml(KIMI, { usage: {}, credit: {} })).toBe("");
  });
});
