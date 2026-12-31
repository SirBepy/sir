// @vitest-environment jsdom

// Settings > Models & effort offers a Google (Antigravity) account on the jobs a sub does, so
// Joe can route the implementer (Build) to Gemini. The daemon's `rule_may_name`
// (routing/mod.rs) is the twin: every row but the push gate, the chats he talks to included.

import { describe, it, expect, vi } from "vitest";

vi.mock("../src/shared/api.ts", () => ({ api: {} }));

const rules = await import("../src/shared/routing-rules.ts");
const kinds = await import("../src/shared/routing-kinds.ts");
const table = await import("../src/views/settings/subviews/models-providers/models-table.ts");
const sheet = await import("../src/views/settings/subviews/models-providers/role-sheet.ts");

const SUB = { id: "s", label: "Claude personal", icon: "user", colour: "#8b5cf6", kind: "subscription", email: "j@x.com" };
const CREDIT = { id: "c", label: "API credit", icon: "user", colour: "#10b981", kind: "api_credit", email: "j@x.com" };
const GOOGLE = {
  id: "g", label: "Google Antigravity", icon: "google-logo", colour: "#4285f4", kind: "harness",
  harness: {
    provider: "antigravity", default_model: "gemini-4-hydrogen",
    models: [
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", efforts: ["low", "medium", "high"] },
      { id: "gemini-4-helium", label: "Gemini 4 Helium", efforts: ["medium"] },
    ],
  },
};
const CHATGPT = { id: "x", label: "ChatGPT", icon: "x", colour: "#10a37f", kind: "harness", harness: { provider: "codex", models: [{ id: "gpt-x", label: "GPT X", efforts: ["low"] }] } };
const ACCOUNTS = [SUB, CREDIT, GOOGLE, CHATGPT];
const CTX = { accounts: ACCOUNTS, claudeModels: ["haiku", "sonnet", "opus", "fable"], newChat: { model: "sonnet", effort: "high" } };

/** The values of the account select of one row, read from the drawn markup. */
function accountOptions(kindId, rule) {
  const host = document.createElement("div");
  host.innerHTML = table.tableRowHtml(kinds.routingKind(kindId), rule, CTX);
  return [...host.querySelectorAll('cc-select[data-cell="account"] option')].map((o) => o.getAttribute("value"));
}

function optionLabels(kindId, rule, cell) {
  const host = document.createElement("div");
  host.innerHTML = table.tableRowHtml(kinds.routingKind(kindId), rule, CTX);
  return [...host.querySelectorAll(`cc-select[data-cell="${cell}"] option`)].map((o) => o.textContent.trim());
}

describe("a Google account on a job's row", () => {
  it("and a ChatGPT account are offered on every row but the gate, the chats Joe talks to included, and API credit never", () => {
    for (const k of kinds.ROUTING_KINDS) {
      const offered = accountOptions(k.id).includes("g");
      const expected = k.id !== "gate";
      expect(offered, k.id).toBe(expected);
      expect(accountOptions(k.id).includes("x"), k.id).toBe(expected);
      expect(accountOptions(k.id), k.id).not.toContain("c");
    }
  });

  it("lists a ChatGPT account's own models and the efforts of its model", () => {
    expect(optionLabels("build", { account_id: "x" }, "model").slice(1)).toEqual(["GPT X"]);
    expect(optionLabels("build", { account_id: "x", model: "gpt-x" }, "effort").slice(1)).toEqual(["Low"]);
  });

  it("names the empty account choice plainly", () => {
    expect(optionLabels("build", undefined, "account")[0]).toBe("Same as main chat");
  });

  it("lists the account's own models, by their labels, and the efforts of the picked model", () => {
    const rule = { account_id: "g" };
    expect(optionLabels("build", rule, "model")).toEqual(["Default model", "Gemini 4 Hydrogen", "Gemini 4 Helium"]);
    expect(optionLabels("build", rule, "effort").slice(1)).toEqual(["Low", "Medium", "High"]);
    expect(optionLabels("build", { account_id: "g", model: "gemini-4-helium" }, "effort").slice(1)).toEqual(["Medium"]);
  });
});

describe("routing-rules helpers for a Google account", () => {
  it("canRunKind mirrors the daemon", () => {
    expect(rules.canRunKind(GOOGLE, "build")).toBe(true);
    expect(rules.canRunKind(GOOGLE, "gate")).toBe(false);
    expect(rules.canRunKind(GOOGLE, "main_chat")).toBe(true);
    expect(rules.canRunKind(GOOGLE, "new_chat")).toBe(true);
    expect(rules.canRunKind(CHATGPT, "build")).toBe(true);
    expect(rules.canRunKind(CHATGPT, "gate")).toBe(false);
    expect(rules.canRunKind(CHATGPT, "main_chat")).toBe(true);
    expect(rules.canRunKind(CHATGPT, "new_chat")).toBe(true);
    expect(rules.canRunKind(CREDIT, "main_chat")).toBe(false);
    expect(rules.canRunKind(CREDIT, "build")).toBe(false);
    expect(rules.canRunKind(SUB, "gate")).toBe(true);
  });

  it("a fallback still never lands on a Google account", () => {
    expect(rules.isRoutableAccount(GOOGLE)).toBe(false);
  });

  it("switching to a Google account drops a Claude model and an effort it lacks", () => {
    const next = rules.withAccount({ account_id: "s", model: "opus", effort: "max" }, "g", GOOGLE);
    expect(next).toEqual({ account_id: "g" });
    const kept = rules.withAccount({ model: "gemini-4-helium", effort: "medium" }, "g", GOOGLE);
    expect(kept).toEqual({ account_id: "g", model: "gemini-4-helium", effort: "medium" });
  });

  it("picking a model that lacks the effort drops the effort in the role sheet", () => {
    const res = sheet.applySheetChange({ account_id: "g", model: "gemini-4-hydrogen", effort: "high" }, "sh-model", "gemini-4-helium", false, CTX);
    expect(res.rule.effort).toBeUndefined();
    expect(res.rule.model).toBe("gemini-4-helium");
  });

  it("the role sheet of a job or a chat offers the Google account and one of the gate does not", () => {
    expect(sheet.sheetBodyHtml("build", {}, CTX, false)).toContain('value="g"');
    expect(sheet.sheetBodyHtml("main_chat", {}, CTX, false)).toContain('value="g"');
    expect(sheet.sheetBodyHtml("gate", {}, CTX, false)).not.toContain('value="g"');
  });
});
