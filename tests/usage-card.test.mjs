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
vi.mock("../src/shared/navigation.ts", () => ({ showView: vi.fn() }));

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

  it("shows three dial placeholders until the first read lands", async () => {
    let release;
    vi.mocked(api.listAccountsStrict).mockImplementation(() => new Promise((r) => { release = r; }));
    vi.mocked(api.getUsageMapStrict).mockResolvedValue({});
    const card = new UsageCard();
    const host = mountHost();
    card.update(host);
    expect(host.querySelectorAll(".ug-skel-dial.v-skeleton")).toHaveLength(3);
    release([{ id: "acc-1", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" }]);
    await flush();
    expect(host.querySelector(".ug-skel")).toBeNull();
    expect(host.querySelector('.oc-cell[data-acc-id="acc-1"]')).not.toBeNull();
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
