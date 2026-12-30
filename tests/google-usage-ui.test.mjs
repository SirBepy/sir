// @vitest-environment jsdom
// asserts: src/shared/google-usage.ts
// asserts: src/shared/usage-dial.ts
// asserts: src/shared/provider-usage-watch.ts
// asserts: src/views/overlay/overlay-logic.ts
// asserts: src/views/dashboard/account-selector.ts
// asserts: src/views/sessions/usage-dials.ts
// asserts: src/views/settings/subviews/models-providers/provider-usage-rows.ts

// A Google (Antigravity) account's plan limits where the frontend draws them: the shared reading
// (`googleGroups`), the tray dial, the dashboard card, the phone header dials and the Settings
// line. The figures are the G0b-rest `agy usage` read as the daemon stores it: percent USED per
// window, grouped by the models they cover. An unknown figure is never 0%; a window nobody
// started has no reset and reads 0% with no safe-pace line.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getProviderUsage: vi.fn(), onProviderUsageChanged: vi.fn(), setProviderUsageSwitch: vi.fn(),
    listAccountsStrict: vi.fn(), getUsageMapStrict: vi.fn(), refreshUsageLive: vi.fn(),
  },
}));
vi.mock("../src/shared/api.ts", () => ({ api: apiMock }));

const { googleGroups, geminiGroup, googleLine } = await import("../src/shared/google-usage.ts");
const { providerGroupsHtml } = await import("../src/shared/usage-dial.ts");
const { ensureProviderUsageWatch } = await import("../src/shared/provider-usage-watch.ts");
const { buildOverlayEntries, buildOverlayGoogleRows } = await import("../src/views/overlay/overlay-logic.ts");
const cards = await import("../src/views/dashboard/account-selector.ts");
const { mountUsageDials } = await import("../src/views/sessions/usage-dials.ts");
const rows = await import("../src/views/settings/subviews/models-providers/provider-usage-rows.ts");

const NOW = Date.parse("2026-12-21T18:00:00Z");
const sub = { id: "acct-sub", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" };
const google = { id: "acct-google", label: "Google", icon: "user", colour: "#4285f4", kind: "harness" };

const win = (group, label, used, resets = null) => ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group });
const read = (windows, over = {}) => ({
  account_id: "acct-google", fetched_at: "2026-12-21T18:00:00Z", windows, balances: [], spend: null,
  available: null, error: null, source: "antigravity", ...over,
});
// agy 1.6.1 on 2026-12-21: Gemini 4.5% of the 5h and 21.4% of the week used with resets, the
// Claude and GPT group untouched (no reset time).
const FIXTURE = read([
  win("Gemini Models", "5h limit", 4.5, "2026-12-21T22:25:00Z"),
  win("Gemini Models", "Weekly limit", 21.4, "2026-12-26T12:00:00Z"),
  win("Claude and GPT models", "5h limit", 0),
  win("Claude and GPT models", "Weekly limit", 0),
]);

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("googleGroups", () => {
  it("reads each group's 5h and week as percent used, in agy's order", () => {
    const g = googleGroups(FIXTURE, NOW);
    expect(g.map((x) => x.name)).toEqual(["Gemini Models", "Claude and GPT models"]);
    expect(g[0].five).toMatchObject({ pct: 5, resetIso: "2026-12-21T22:25:00Z" });
    expect(g[0].week).toMatchObject({ pct: 21, resetIso: "2026-12-26T12:00:00Z" });
    expect(typeof g[0].five.safePct).toBe("number");
  });

  it("a window nobody started reads 0% with no safe-pace line and no reset", () => {
    const [, other] = googleGroups(FIXTURE, NOW);
    expect(other.five).toEqual({ pct: 0, safePct: null, resetIso: null });
    expect(other.week).toEqual({ pct: 0, safePct: null, resetIso: null });
  });

  it("no read, an errored read and a window whose reset passed are all unknown, never 0%", () => {
    expect(googleGroups(undefined, NOW)).toEqual([]);
    expect(googleGroups(read(FIXTURE.windows, { error: "agy did not answer" }), NOW)).toEqual([]);
    const stale = read([win("Gemini Models", "5h limit", 50, "2026-12-21T17:00:00Z")]);
    expect(googleGroups(stale, NOW)[0].five.pct).toBeNull();
  });

  it("geminiGroup picks the Gemini group wherever it sits and never stands another group in for it", () => {
    const reversed = googleGroups(read([...FIXTURE.windows.slice(2), ...FIXTURE.windows.slice(0, 2)]), NOW);
    expect(geminiGroup(reversed).name).toBe("Gemini Models");
    expect(geminiGroup(googleGroups(read([win("Claude and GPT models", "5h limit", 1)]), NOW))).toBeNull();
    expect(googleLine(read([win("Claude and GPT models", "5h limit", 1)]), NOW).text).toBe("Usage unknown");
    expect(geminiGroup([])).toBeNull();
  });
});

describe("googleLine", () => {
  it("is the Gemini group's 5h with its reset, then the week", () => {
    const l = googleLine(FIXTURE, NOW);
    expect(l.text).toMatch(/^5h 5% · resets in .+ · week 21%$/);
    expect(l.error).toBeNull();
  });

  it("reads Usage unknown, carrying the error for the tooltip, when nothing was read", () => {
    expect(googleLine(undefined, NOW)).toEqual({ text: "Usage unknown", error: null });
    expect(googleLine(read([], { error: "agy not found" }), NOW)).toEqual({ text: "Usage unknown", error: "agy not found" });
  });
});

describe("the tray dial", () => {
  it("a Google account is its own entry after the plan dials, drawn from the Gemini group only", () => {
    const entries = buildOverlayEntries([sub, google], {}, {}, NOW, { "acct-google": FIXTURE });
    expect(entries.map((e) => e.kind)).toEqual(["plan", "google"]);
    const row = entries[1].row;
    expect(row).toMatchObject({ id: "acct-google", icon: "google-logo", hasData: true, sessionLimited: true });
    expect(row.session.pct).toBe(5);
    expect(row.weekly.pct).toBe(21);
  });

  it("with no read the dial is drawn empty, not full", () => {
    const [row] = buildOverlayGoogleRows([sub, google], {}, NOW);
    expect(row).toMatchObject({ id: "acct-google", hasData: false });
    expect(row.session.pct).toBeNull();
  });
});

describe("providerGroupsHtml", () => {
  const groups = [{ name: "Claude", cells: "<i>a</i>" }, { name: "Gemini", cells: "<i>b</i>" }];

  it("one provider alone draws its cells exactly as before", () => {
    expect(providerGroupsHtml([groups[0], { name: "Gemini", cells: "" }], true)).toBe("<i>a</i>");
  });

  it("two providers get a hairline between them and, in the tray, a small name each", () => {
    const html = providerGroupsHtml(groups, true);
    expect(html.match(/oc-prov-rule/g)).toHaveLength(1);
    expect(html).toContain('<span class="oc-prov-name">Claude</span>');
    expect(html).toContain('<span class="oc-prov-name">Gemini</span>');
  });

  it("the phone header keeps the hairline and drops the names", () => {
    const html = providerGroupsHtml(groups, false);
    expect(html).toContain("oc-prov-rule");
    expect(html).not.toContain("oc-prov-name");
  });
});

describe("the dashboard card", () => {
  const settings = {};
  const draw = (usage) => {
    const root = document.createElement("div");
    root.innerHTML = cards.buildGoogleCardsHTML([google], { "acct-google": usage }, settings, NOW);
    return root;
  };

  it("holds one pair of rings per group agy reports, each under its small group name", () => {
    const root = draw(FIXTURE);
    expect(root.querySelectorAll(".dash-gcard")).toHaveLength(1);
    expect([...root.querySelectorAll(".dash-gname")].map((e) => e.textContent)).toEqual(["Gemini Models", "Claude and GPT models"]);
    expect(root.querySelectorAll(".dash-ring-col")).toHaveLength(4);
  });

  it("the untouched group reads 0% under 5h and 7d with no safe-pace line, never --", () => {
    const root = draw(FIXTURE);
    const [, second] = root.querySelectorAll(".dash-ring-row");
    expect(second.textContent).not.toContain("--");
    expect([...second.querySelectorAll(".dash-ring-cur")].map((e) => e.textContent)).toEqual(["0%", "0%"]);
    expect(second.querySelector(".dash-ring-safe")).toBeNull();
    const [first] = root.querySelectorAll(".dash-ring-row");
    expect(first.querySelectorAll(".dash-ring-safe")).toHaveLength(2);
  });

  it("no read says No data yet and an errored read Usage unknown", () => {
    expect(draw(undefined).querySelector(".dash-ring-empty").textContent).toBe("No data yet");
    expect(draw(read([], { error: "boom" })).querySelector(".dash-ring-empty").textContent).toBe("Usage unknown");
  });

  it("is not a plan card: a click reads the limits again and never selects an account", () => {
    const root = document.createElement("div");
    root.innerHTML = cards.buildAccountCardsHTML([sub], {}, "acct-sub", {}) + cards.buildGoogleCardsHTML([google], { "acct-google": FIXTURE }, {}, NOW);
    const select = vi.fn();
    const refresh = vi.fn();
    cards.wireAccountCardClicks(root, select);
    cards.wireGoogleCardClicks(root, refresh);
    root.querySelector(".dash-gcard").click();
    expect(refresh).toHaveBeenCalledWith("acct-google");
    expect(select).not.toHaveBeenCalled();
    root.querySelector(".dash-gcard").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("providerSectionsHtml puts a heading over each provider's cards and skips an empty one", () => {
    const html = cards.providerSectionsHtml([{ name: "Claude", html: "<b>c</b>" }, { name: "Gemini", html: "<b>g</b>" }, { name: "Codex", html: "" }]);
    expect([...html.matchAll(/dash-prov-h">([^<]+)</g)].map((m) => m[1])).toEqual(["Claude", "Gemini"]);
  });
});

describe("ensureProviderUsageWatch", () => {
  it("starts for a Google account, which has figures of its own to read", () => {
    apiMock.getProviderUsage.mockReset().mockResolvedValue({ usage: {}, tokens: {} });
    apiMock.onProviderUsageChanged.mockReset().mockImplementation(() => () => {});
    expect(ensureProviderUsageWatch(null, [sub], () => {})).toBeNull();
    expect(ensureProviderUsageWatch(null, [sub, google], () => {})).not.toBeNull();
  });
});

describe("the phone header dials", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const m of Object.values(apiMock)) m.mockReset();
    apiMock.onProviderUsageChanged.mockImplementation(() => () => {});
  });

  it("a Google account's dial follows Claude's behind a hairline, with no provider name", async () => {
    apiMock.listAccountsStrict.mockResolvedValue([sub, google]);
    apiMock.getUsageMapStrict.mockResolvedValue({});
    apiMock.getProviderUsage.mockResolvedValue({ usage: { "acct-google": FIXTURE }, tokens: {} });
    const host = document.createElement("div");
    const teardown = mountUsageDials(host);
    await flush();
    expect(host.querySelector(".oc-prov-rule")).not.toBeNull();
    expect(host.querySelector(".oc-prov-name")).toBeNull();
    expect([...host.querySelectorAll(".oc-cell")].map((c) => c.dataset.accId)).toEqual(["acct-sub", "acct-google"]);
    teardown();
  });

  it("a Claude-only setup never asks the daemon for Google figures", async () => {
    apiMock.listAccountsStrict.mockResolvedValue([sub]);
    apiMock.getUsageMapStrict.mockResolvedValue({});
    const host = document.createElement("div");
    const teardown = mountUsageDials(host);
    await flush();
    expect(apiMock.getProviderUsage).not.toHaveBeenCalled();
    expect(host.querySelector(".oc-prov-rule")).toBeNull();
    teardown();
  });

  it("a cache written before Google dials existed still paints", async () => {
    localStorage.setItem("cc_usage_dials_v1", JSON.stringify({ accounts: [sub, google], usageMap: {} }));
    apiMock.listAccountsStrict.mockRejectedValue(new Error("tunnel down"));
    apiMock.getUsageMapStrict.mockRejectedValue(new Error("tunnel down"));
    const host = document.createElement("div");
    const teardown = mountUsageDials(host);
    await flush();
    expect(host.hidden).toBe(false);
    expect(host.querySelector(".oc-cell[data-acc-id='acct-google']")).not.toBeNull();
    teardown();
  });

  it("tapping the Google dial opens its card with both groups", async () => {
    apiMock.listAccountsStrict.mockResolvedValue([sub, google]);
    apiMock.getUsageMapStrict.mockResolvedValue({});
    apiMock.getProviderUsage.mockResolvedValue({ usage: { "acct-google": FIXTURE }, tokens: {} });
    const host = document.createElement("div");
    document.body.append(host);
    const teardown = mountUsageDials(host);
    await flush();
    host.querySelector(".oc-cell[data-acc-id='acct-google']").click();
    const menu = document.querySelector(".usage-detail-menu");
    expect(menu).not.toBeNull();
    expect(menu.querySelectorAll(".dash-gname")).toHaveLength(2);
    expect(menu.querySelector(".dash-acard")).toBeNull();
    teardown();
    host.remove();
  });
});

describe("the Settings line", () => {
  beforeEach(() => {
    rows.stopProviderUsage();
    apiMock.getProviderUsage.mockReset();
    apiMock.onProviderUsageChanged.mockReset().mockImplementation(() => () => {});
  });

  it("a Google row carries the quiet figures slot and a Claude row does not", () => {
    expect(rows.providerUsageSlotHtml(sub)).toBe("");
    const html = rows.providerUsageSlotHtml(google);
    expect(html).toContain('data-usage-for="acct-google"');
    expect(html).toContain("Usage unknown");
    expect(html).not.toContain("Show plan usage");
  });

  it("repaints the slot as a Gemini line when the figures arrive", async () => {
    apiMock.getProviderUsage.mockResolvedValue({ usage: { "acct-google": FIXTURE }, tokens: {} });
    const root = document.createElement("div");
    root.innerHTML = rows.providerUsageSlotHtml(google);
    rows.ensureProviderUsage(root, [google]);
    await flush();
    expect(root.querySelector(".mp-usage").textContent).toMatch(/^5h 5% · resets in .+ · week 21%$/);
  });
});
