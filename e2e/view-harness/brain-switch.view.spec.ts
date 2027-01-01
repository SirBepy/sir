// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-25 (Settings S3): Chat defaults lost its default model, effort and offered-models fields to Models & effort; the brain switches asserted here are untouched.
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts
import { test, expect } from "@playwright/test";
import { invokeCalls, mountView } from "./harness";

// The brain switch in Settings > Chat defaults: off until set, and it saves the key the
// daemon reads (`daemon::brain::SETTING_KEY`). The Rust tests cover what the key does.

test("the brain switch is off by default", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void" }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrain")).not.toBeChecked();
});

test("the brain switch reads the saved key", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void", brainEnabled: true }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrain")).toBeChecked();
});

test("the vault sync switch is off by default, reads its key and saves it", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void" }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrainVaultSync")).not.toBeChecked();
  await page.locator(".kit-row", { has: page.locator("#chatDefaultsBrainVaultSync") }).locator(".kit-toggle-track").click();
  await expect
    .poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated?.["brainVaultSync"];
    })
    .toBe(true);
});

test("the vault sync switch reads the saved key", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void", brainVaultSync: true }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrainVaultSync")).toBeChecked();
});

test("the session review switch is off by default, reads its key and saves it", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void" }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrainReview")).not.toBeChecked();
  await page.locator(".kit-row", { has: page.locator("#chatDefaultsBrainReview") }).locator(".kit-toggle-track").click();
  await expect
    .poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated?.["brainReview"];
    })
    .toBe(true);
});

test("the session review switch reads the saved key", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void", brainReview: true }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrainReview")).toBeChecked();
});

test("the daily digest switch is off by default, reads its key and saves it", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void" }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrainDigest")).not.toBeChecked();
  await page.locator(".kit-row", { has: page.locator("#chatDefaultsBrainDigest") }).locator(".kit-toggle-track").click();
  await expect
    .poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated?.["brainDigest"];
    })
    .toBe(true);
});

test("the daily digest switch reads the saved key", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void", brainDigest: true }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsBrainDigest")).toBeChecked();
});

test("turning the brain switch on saves brainEnabled", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void" }, save_settings: null } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await page.locator(".kit-row", { has: page.locator("#chatDefaultsBrain") }).locator(".kit-toggle-track").click();
  await expect
    .poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated?.["brainEnabled"];
    })
    .toBe(true);
});

// Checked 2026-12-15: the Chat defaults review switch tooltip gained a sentence; nothing here asserts its text.

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.
