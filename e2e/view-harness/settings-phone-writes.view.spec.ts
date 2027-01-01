// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/setting-write.ts, src/views/settings/subviews/chat-defaults/chat-defaults.ts, src/views/settings/subviews/dashboard/dashboard.ts, src/views/settings/subviews/brain/brain.ts, src/views/settings/subviews/appearance/appearance.ts, src/views/settings/subviews/appearance/theme-picker.ts, src/views/settings/subviews/notifications/notifications.ts, src/views/settings/subviews/voice/voice.ts, src/views/settings/ui.ts, src/views/sessions/chat-dashboard/chat-view-pref.ts, src/shared/http-transport.ts
import { test, expect, type Page } from "@playwright/test";
import { ccValue, pickCc } from "./cc-select-pick";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// What the phone may change from Settings (daemon/methods/phone_settings.rs): the theme, the chat behaviour
// switches and compaction go through `set_setting`; a page the phone cannot change says "Only on the PC".
// The desktop's Chat defaults has no New chats section any more (its model and effort are the Models page's row).

type Rpc = { method: string; params?: Record<string, unknown> };

/** The harness's phone invoke map for the two writes, recording every call; `save_settings` is the whole-object write the daemon refuses. */
function phoneWrites(seen: Rpc[], settings: Record<string, unknown>): Record<string, unknown> {
  return {
    get_settings: settings,
    set_setting: (p?: Record<string, unknown>) => { seen.push({ method: "set_setting", params: p }); return { ok: true, value: p?.["value"] }; },
    save_settings: () => { seen.push({ method: "save_settings" }); return null; },
  };
}

const sent = (seen: Rpc[], key: string): Rpc | undefined => seen.find((c) => c.method === "set_setting" && c.params?.["key"] === key);

test.describe("view-harness / Settings from the phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("Appearance: the theme picker is on the phone and a pick sends the one key", async ({ page }) => {
    const seen: Rpc[] = [];
    await mountViewPhone(page, { view: "settings-appearance", invoke: phoneWrites(seen, { theme: "void" }) });
    await page.locator(".view-settings-appearance .tp-option").first().waitFor();
    await expect(page.locator("#hideInMeetingSwitch")).toHaveCount(0);
    await page.locator(".tp-seg button[data-mode='light']").click();
    await expect.poll(() => sent(seen, "theme")?.params?.["value"]).toBe("void-light");
    expect(seen.some((c) => c.method === "save_settings")).toBe(false);
    await capture(page.locator(".view-settings-appearance"), "settings-phone-appearance");
  });

  test("Chats: the behaviour rows work from the phone, with no New chats section", async ({ page }) => {
    const seen: Rpc[] = [];
    await mountViewPhone(page, { view: "settings-chat-defaults", invoke: phoneWrites(seen, { theme: "void" }) });
    await page.locator(".view-settings-chat-defaults").waitFor();
    await expect(page.locator(".view-settings-chat-defaults")).not.toContainText("New chats");
    await expect(page.locator("#chatDefaultsBrain, #chatDefaultsOffload, [id^='chatDefaultsSection-']")).toHaveCount(0);

    await pickCc(page.locator("#chatDefaultsChatView"), "messages");
    await expect.poll(() => sent(seen, "chatView")?.params?.["value"]).toBe("messages");

    await page.locator(".kit-row", { has: page.locator("#chatDefaultsCompactOn") }).locator(".kit-toggle-track").click();
    await expect.poll(() => sent(seen, "autoCompact")?.params?.["value"]).toEqual({ on: expect.any(Boolean) });

    expect(seen.some((c) => c.method === "save_settings")).toBe(false);
    await capture(page.locator(".view-settings-chat-defaults"), "settings-phone-chat-defaults");
  });

  test("Dashboard: a card switch sends the one key", async ({ page }) => {
    const seen: Rpc[] = [];
    await mountViewPhone(page, { view: "settings-dashboard", invoke: phoneWrites(seen, { theme: "void", dashboardSections: { links: true } }) });
    await page.locator(".view-settings-dashboard").waitFor();
    await page.locator(".kit-row", { has: page.locator("#chatDefaultsSection-tests") }).locator(".kit-toggle-track").click();
    await expect.poll(() => sent(seen, "dashboardSections")?.params?.["value"]).toEqual({ tests: expect.any(Boolean) });
    expect(seen.some((c) => c.method === "save_settings")).toBe(false);
    await capture(page.locator(".view-settings-dashboard"), "settings-phone-dashboard");
  });

  test("Brain: nothing to change, one Only on the PC notice", async ({ page }) => {
    await mountViewPhone(page, { view: "settings-brain", invoke: { get_settings: { theme: "void" } } });
    await page.locator(".view-settings-only-on-pc .only-on-pc").waitFor();
    await expect(page.locator(".only-on-pc")).toContainText("Only on the PC");
    await expect(page.locator("#chatDefaultsBrain")).toHaveCount(0);
  });

  test("Voice: the dictation switch is on the phone and sends the one key", async ({ page }) => {
    const seen: Rpc[] = [];
    await mountViewPhone(page, { view: "settings-voice", invoke: phoneWrites(seen, { theme: "void" }) });
    await page.locator("#voiceDictationSwitch").waitFor({ state: "attached" });
    await page.locator(".kit-row", { has: page.locator("#voiceDictationSwitch") }).locator(".kit-toggle-track").click();
    await expect.poll(() => sent(seen, "voiceDictationEnabled")?.params?.["value"]).toBe(true);
    expect(seen.some((c) => c.method === "save_settings")).toBe(false);
  });

  test("Notifications: the mute switches are on the phone and send one key each", async ({ page }) => {
    const seen: Rpc[] = [];
    await mountViewPhone(page, { view: "settings-notifications", invoke: phoneWrites(seen, { theme: "void" }) });
    await page.locator("#muteAllSwitch").waitFor({ state: "attached" });
    await page.locator(".kit-row", { has: page.locator("#muteAllSwitch") }).locator(".kit-toggle-track").click();
    await expect.poll(() => sent(seen, "muteAll")?.params?.["value"]).toBe(true);
    await page.locator(".kit-row", { has: page.locator("#pauseInMeetingSwitch") }).locator(".kit-toggle-track").click();
    await expect.poll(() => sent(seen, "pauseInMeeting")?.params?.["value"]).toBe(false);
    // The PC's sound card and audio device have no phone control.
    await expect(page.locator("#audioOutputDevice, #notifCards")).toHaveCount(0);
    expect(seen.some((c) => c.method === "save_settings")).toBe(false);
  });

});

test.describe("view-harness / Settings Chat defaults on the desktop", () => {
  test("has no New chats section and no model row", async ({ page }: { page: Page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void", chatView: "dashboard", dashboardSections: { links: true } }, save_settings: null } });
    await page.locator(".view-settings-chat-defaults").waitFor();
    await expect(page.locator(".view-settings-chat-defaults")).not.toContainText("New chats");
    await expect(page.locator(".view-settings-chat-defaults")).not.toContainText("Model and effort");
    await expect.poll(() => ccValue(page.locator("#chatDefaultsChatView"))).toBe("dashboard");
    await capture(page.locator(".view-settings-chat-defaults"), "settings-desktop-chat-defaults");
  });

  test("the Dashboard page saves a card switch through save_settings, keeping the stored ones", async ({ page }: { page: Page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-dashboard", invoke: { get_settings: { theme: "void", dashboardSections: { links: true } }, save_settings: null } });
    await page.locator(".view-settings-dashboard").waitFor();
    await capture(page.locator(".view-settings-dashboard"), "settings-desktop-dashboard");
    await page.locator(".kit-row", { has: page.locator("#chatDefaultsSection-tests") }).locator(".kit-toggle-track").click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").length).toBeGreaterThan(0);
    const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated: { dashboardSections: Record<string, boolean> } };
    // The stored section stays, the switched one is added: a write names only what it changes.
    expect(saved.updated.dashboardSections).toMatchObject({ links: true, tests: expect.any(Boolean) });
  });
});