// Reviewed 2026-12-25 (Settings S3): the Models & effort nav row and search entries now show on the phone too (read-only there) and Chat defaults' model entries point at it; the Modes page asserted here is untouched.
// Reviewed 2026-12-25 (Settings redesign S2: the Settings page lists Accounts and Models & effort as two sections): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/settings/subviews/modes/modes.ts, src/views/settings/subviews/modes/modes.css, src/views/settings/subviews/modes/modes-logic.ts, src/views/settings/settings.ts, src/views/command-palette/settings-index.ts
import { test, expect } from "@playwright/test";
import { capture, invokeCalls, mountView } from "./harness";

// Settings > Modes: the mode switch, the Focus pin, which projects Sleep may answer a final stamp in, and a
// daily Sleep on a schedule. Desktop only (the page also writes settings, which a phone cannot), so no phone page.

const SETTINGS = {
  theme: "void",
  projects: [
    { id: "p-sir", name: "Sir", path: "C:/x/sir" },
    { id: "p-biller", name: "Biller", path: "C:/x/biller" },
  ],
  attention: { project_order: [], focus_project: null, sleep_stamp_projects: ["p-biller"] },
};

async function open(page: import("@playwright/test").Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mountView(page, {
    view: "settings-modes",
    invoke: { get_settings: SETTINGS, get_mode: { mode: null, flags: [] }, set_mode: { mode: "sleep", flags: [] }, schedule_create: { id: "s1" } },
  });
  await page.locator(".view-settings-modes").waitFor();
}

test.describe("view-harness / Settings > Modes", () => {
  test("lists the mode, the pin, the stamp projects and the schedule", async ({ page }) => {
    await open(page);
    await expect(page.locator(".kit-section-title")).toHaveText(["Mode", "Focus", "Sleep may take stamps", "Sleep on a schedule"]);
    // Only the project Joe allowed is ticked.
    await expect(page.locator("#modeStamp-p-biller")).toBeChecked();
    await expect(page.locator("#modeStamp-p-sir")).not.toBeChecked();
    await capture(page, "settings-modes");
  });

  test("ticking a project saves it, and Schedule every day creates the Sleep and Normal items", async ({ page }) => {
    await open(page);
    await page.locator("#modeStamp-p-sir").evaluate((el) => (el as HTMLInputElement).click());
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").length).toBeGreaterThan(0);
    const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)!.args as { updated: { attention: { sleep_stamp_projects: string[] } } };
    expect(saved.updated.attention.sleep_stamp_projects.sort()).toEqual(["p-biller", "p-sir"]);

    await page.locator("#sleepSchedule").click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "schedule_create").length).toBe(2);
    const made = (await invokeCalls(page)).filter((c) => c.cmd === "schedule_create").map((c) => c.args as { kind: { type: string; mode: string }; recurrence: { time: string; rule: { type: string } } });
    expect(made.map((m) => m.kind)).toEqual([{ type: "set_mode", mode: "sleep" }, { type: "set_mode", mode: "normal" }]);
    expect(made.map((m) => m.recurrence)).toEqual([
      { time: "01:30", rule: { type: "daily" } },
      { time: "09:00", rule: { type: "daily" } },
    ]);
  });

  test("a failed second item removes the first, so no Sleep is left without its Normal", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
      const orig = core.invoke;
      let creates = 0;
      core.invoke = (c, a) => {
        if (c === "schedule_create") return ++creates === 1 ? orig(c, a) : Promise.reject(new Error("disk full"));
        return orig(c, a);
      };
    });
    await page.locator("#sleepSchedule").click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "schedule_delete").length).toBe(1);
    const del = (await invokeCalls(page)).find((c) => c.cmd === "schedule_delete")!;
    expect(del.args).toEqual({ id: "s1" });
    await expect(page.locator("#sleepSchedule")).toBeEnabled();
  });
});
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (the phone's Settings moved from the bottom bar into the ⋮ sheet, the phone Settings index gained a back arrow to Jarvis, the recorder's bar place is off): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed 2027-01-01 (Power & startup is desktop-only and draws no Gaming toggle; remote-access uses the shared escapeHtml): nothing this spec asserts changed.
// Reviewed 2027-01-01 (Settings: Chats, Dashboard and Brain pages, the Offload row on Remote access): this spec's contract still holds.
