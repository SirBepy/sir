// @vitest-environment jsdom
// asserts: src/views/sessions/usage-source.ts, src/shared/api.ts

// The shared usage source built on the real api reads: a failed list_accounts or get_usage_map keeps the dials already
// drawn instead of reading as "no accounts" (the plain api reads swallow a throw into [] / {}).

import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../src/shared/ipc.ts", () => ({ invoke }));

const claude = { id: "acc-1", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("usageSource() on the real api reads", () => {
  beforeEach(() => {
    vi.resetModules();
    invoke.mockReset();
    localStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("keeps the drawn dials when a later list_accounts call fails", async () => {
    invoke.mockImplementation(async (cmd) => {
      if (cmd === "list_accounts") return [claude];
      if (cmd === "get_usage_map") return {};
      return {};
    });
    const { usageSource } = await import("../src/views/sessions/usage-source.ts");
    const src = usageSource();
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    expect(last?.accounts).toEqual([claude]);

    invoke.mockImplementation(async (cmd) => {
      if (cmd === "list_accounts") throw new Error("tunnel down");
      return {};
    });
    await src.refresh();
    expect(last?.accounts).toEqual([claude]);
    expect(src.settled()).toBe(true);
  });

  it("keeps the drawn dials when get_usage_map fails", async () => {
    invoke.mockImplementation(async (cmd) => (cmd === "list_accounts" ? [claude] : {}));
    const { usageSource } = await import("../src/views/sessions/usage-source.ts");
    const src = usageSource();
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    invoke.mockImplementation(async (cmd) => {
      if (cmd === "get_usage_map") throw new Error("tunnel down");
      return [];
    });
    await src.refresh();
    expect(last?.accounts).toEqual([claude]);
  });
});

describe("the plain api reads", () => {
  it("still answer [] / {} on a failed call, for every other caller", async () => {
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    invoke.mockReset();
    invoke.mockRejectedValue(new Error("down"));
    const { api } = await import("../src/shared/api.ts");
    expect(await api.listAccounts()).toEqual([]);
    expect(await api.getUsageMap()).toEqual({});
    await expect(api.listAccountsStrict()).rejects.toThrow("down");
    await expect(api.getUsageMapStrict()).rejects.toThrow("down");
  });
});
