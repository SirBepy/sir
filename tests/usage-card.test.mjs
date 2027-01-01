// @vitest-environment jsdom
// The desktop Jarvis Usage card (src/views/sessions/chat-dashboard/usage-card.ts): placeholders until the first
// figures, and a first read that fails with nothing cached says so instead of promising figures forever.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/api.ts", () => ({
  api: {
    listAccountsStrict: vi.fn(),
    getUsageMapStrict: vi.fn(),
    getProviderUsage: vi.fn(),
    refreshUsageLive: vi.fn(),
  },
}));

import { api } from "../src/shared/api.ts";
import { UsageCard } from "../src/views/sessions/chat-dashboard/usage-card.ts";

const flush = () => new Promise((r) => setTimeout(r, 0));

function mountHost() {
  const card = document.createElement("section");
  card.className = "cdash-usage";
  card.innerHTML = '<div class="ug-host"></div>';
  document.body.append(card);
  return card.querySelector(".ug-host");
}

describe("usage card", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
    vi.mocked(api.listAccountsStrict).mockReset();
    vi.mocked(api.getUsageMapStrict).mockReset();
  });

  it("shows three card placeholders until the first read lands", async () => {
    let release;
    vi.mocked(api.listAccountsStrict).mockImplementation(() => new Promise((r) => { release = r; }));
    vi.mocked(api.getUsageMapStrict).mockResolvedValue({});
    const card = new UsageCard();
    const host = mountHost();
    card.update(host);
    expect(host.querySelectorAll(".ug-skel-card")).toHaveLength(3);
    expect(host.querySelectorAll(".ug-skel-dial.v-skeleton")).toHaveLength(6);
    release([{ id: "acc-1", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" }]);
    await flush();
    expect(host.querySelector(".ug-skel")).toBeNull();
    expect(host.querySelector('.ug-acct[data-acc-id="acc-1"]')).not.toBeNull();
    card.detach();
  });

  const later = (ms) => new Date(Date.now() + ms).toISOString();
  async function drawn() {
    vi.mocked(api.listAccountsStrict).mockResolvedValue([{ id: "acc-1", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" }]);
    vi.mocked(api.getUsageMapStrict).mockResolvedValue({
      "acc-1": { hour: "", session_pct: 38, weekly_pct: 15, session_resets_at: later(2.2 * 3_600_000), weekly_resets_at: later(100 * 3_600_000), extra_usage: null },
    });
    const card = new UsageCard();
    const host = mountHost();
    card.update(host);
    await flush();
    return { card, host };
  }
  const over = (el, type = "pointerover") => el.dispatchEvent(new MouseEvent(type, { bubbles: true }));

  it("writes each account's figures on its card: a ring with the percent used, the time to each reset and its clock", async () => {
    const { card, host } = await drawn();
    const five = host.querySelector('.ug-acct[data-acc-id="acc-1"] .ug-met[data-win="5h"]');
    const week = host.querySelector('.ug-acct[data-acc-id="acc-1"] .ug-met[data-win="7d"]');
    expect(five.querySelector(".ug-pct").textContent).toBe("38%");
    expect(week.querySelector(".ug-pct").textContent).toBe("15%");
    expect(five.querySelector(".ug-safe").textContent).toMatch(/^\/\d+%$/);
    expect(five.querySelector(".ug-reset").textContent).toMatch(/^2h \d+m$/);
    expect(week.querySelector(".ug-reset").textContent).toMatch(/^4d \d+h$/);
    expect(five.querySelector(".ug-clock").textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(week.querySelector(".ug-clock").textContent).toMatch(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
    // The ring's solid arc is as long as the percent says (38% of 360 degrees).
    expect(five.querySelector(".ug-ring").getAttribute("style")).toContain("--ug-a:136.8deg");
    expect(host.querySelector(".ug-acct .ug-name").textContent).toBe("personal");
    card.detach();
  });

  it("hovering a part opens a tooltip that explains it, and leaving closes it", async () => {
    const { card, host } = await drawn();
    over(host.querySelector('.ug-met[data-win="5h"] .ug-pct'));
    const tip = document.querySelector(".ug-tip");
    expect(tip.classList.contains("is-open")).toBe(true);
    expect(tip.textContent).toContain("38% of the 5-hour limit used");
    expect(tip.textContent).toContain("safe pace");
    over(host.querySelector(".ug-ref"));
    expect(tip.textContent).toContain("A Claude account");
    over(host.querySelector('.ug-met[data-win="7d"] .ug-clock'));
    expect(tip.textContent).toMatch(/7-day limit resets /);
    over(host.querySelector(".ug-prov"));
    expect(tip.textContent).toContain("Claude");
    over(host, "pointerleave");
    expect(tip.classList.contains("is-open")).toBe(false);
    card.detach();
  });

  it("keyboard focus opens the same tooltip as hover: the limit, its percent and its reset clock", async () => {
    const { card, host } = await drawn();
    const met = host.querySelector('.ug-met[data-win="5h"]');
    expect(met.getAttribute("tabindex")).toBe("0");
    met.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    const tip = document.querySelector(".ug-tip");
    expect(tip.classList.contains("is-open")).toBe(true);
    expect(tip.textContent).toMatch(/5-hour limit: 38% used, resets \d{2}:\d{2}/);
    met.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(tip.classList.contains("is-open")).toBe(false);
    card.detach();
  });

  it("a poll that changes a figure patches the text in place and keeps the same row nodes", async () => {
    const { card, host } = await drawn();
    const row = host.querySelector(".ug-acct");
    const pct = row.querySelector('.ug-met[data-win="5h"] .ug-pct');
    vi.mocked(api.getUsageMapStrict).mockResolvedValue({
      "acc-1": { hour: "", session_pct: 52, weekly_pct: 15, session_resets_at: later(2.2 * 3_600_000), weekly_resets_at: later(100 * 3_600_000), extra_usage: null },
    });
    const { usageSource } = await import("../src/views/sessions/usage-source.ts");
    await usageSource().refresh();
    expect(host.querySelector(".ug-acct")).toBe(row);
    expect(row.querySelector('.ug-met[data-win="5h"] .ug-pct')).toBe(pct);
    expect(pct.textContent).toBe("52%");
    card.detach();
  });

  it("a first read that fails with nothing cached says so, with no placeholders left busy", async () => {
    vi.mocked(api.listAccountsStrict).mockRejectedValue(new Error("daemon down"));
    vi.mocked(api.getUsageMapStrict).mockRejectedValue(new Error("daemon down"));
    const card = new UsageCard();
    const host = mountHost();
    card.update(host);
    await flush();
    expect(host.querySelector(".ug-none")?.textContent).toBe("Usage did not load. Trying again every minute.");
    expect(host.querySelector(".ug-skel, [aria-busy]")).toBeNull();
    card.detach();
  });
});
