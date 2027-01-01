// writeSetting / writeRouteRule (src/shared/setting-write.ts): the desktop saves through updateSettings,
// the phone sends the one key to `set_setting` because it is refused `save_settings`.
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
let remote = false;
let cache = {};

vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
vi.mock("../src/shared/transport.ts", async (importOriginal) => ({ ...(await importOriginal()), isRemote: () => remote }));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => cache, setSettings: (s) => { cache = s; } }));

const { PHONE_SETTING_KEYS, writeRouteRule, writeSetting } = await import("../src/shared/setting-write.ts");

beforeEach(() => {
  invokeMock.mockReset();
  remote = false;
  cache = {};
});

describe("writeSetting", () => {
  it("on the desktop saves the whole object on top of a fresh read and merges an object value", async () => {
    invokeMock.mockImplementation(async (cmd) => (cmd === "get_settings" ? { theme: "void", dashboardSections: { links: true } } : null));
    await writeSetting("dashboardSections", { picks: false });
    const save = invokeMock.mock.calls.find((c) => c[0] === "save_settings");
    expect(save[1].updated).toEqual({ theme: "void", dashboardSections: { links: true, picks: false } });
    expect(invokeMock.mock.calls.some((c) => c[0] === "set_setting")).toBe(false);
  });

  it("on the phone sends the one key to set_setting and never save_settings, and updates the cache", async () => {
    remote = true;
    cache = { theme: "void", dashboardSections: { links: true } };
    invokeMock.mockResolvedValue({ ok: true, value: { links: true, picks: false } });
    await writeSetting("dashboardSections", { picks: false });
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("set_setting", { key: "dashboardSections", value: { picks: false } });
    expect(cache).toEqual({ theme: "void", dashboardSections: { links: true, picks: false } });
  });

  it("on the phone a refused write rejects and leaves the cache as it was", async () => {
    remote = true;
    cache = { theme: "void" };
    invokeMock.mockRejectedValue(new Error("not a setting the phone may change"));
    await expect(writeSetting("autostart", true)).rejects.toThrow("not a setting");
    expect(cache).toEqual({ theme: "void" });
  });
});

describe("the phone's key list", () => {
  it("names the model, effort and appearance first and none of the PC-only keys", () => {
    for (const key of ["theme", "defaultModel", "defaultEffort"]) expect(PHONE_SETTING_KEYS).toContain(key);
    for (const key of ["autostart", "brainEnabled", "offloadReadOnlySubs", "hideInMeeting", "routing", "audioOutputDevice"]) {
      expect(PHONE_SETTING_KEYS).not.toContain(key);
    }
  });
});

describe("the daemon's key list", () => {
  it("is the same list the page sends, so a page never offers a control the daemon refuses", async () => {
    const { readFileSync } = await import("node:fs");
    const rust = readFileSync(new URL("../src-tauri/src/daemon/methods/phone_settings.rs", import.meta.url), "utf8");
    const keys = [...rust.matchAll(/^\s*\("([A-Za-z]+)",\s*Shape::/gm)].map((m) => m[1]);
    expect([...keys].sort()).toEqual([...PHONE_SETTING_KEYS].sort());
  });
});

describe("writeRouteRule", () => {
  it("sends one row's model or effort to set_route_rule", async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await writeRouteRule("personal", "plan", { effort: "high" });
    expect(invokeMock).toHaveBeenCalledWith("set_route_rule", { group: "personal", kind: "plan", effort: "high" });
  });
});
