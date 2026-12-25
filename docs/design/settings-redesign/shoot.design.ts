// Renders the agreed Settings redesign pictures inside the real app.
// The view harness boots the SPA against a mocked backend, opens today's Settings
// > Accounts page so every Settings stylesheet, the Void theme, the fonts and the
// Phosphor icons are loaded, then mounts each state's markup from the HTML files
// beside this script. The phone states mount through mountViewPhone, the real
// phone path (mountView at phone width is a narrow desktop window).
// Run: see playwright.design.config.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, type Page } from "@playwright/test";
import { mountView, mountViewPhone } from "../../../e2e/view-harness/harness";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(path.join(HERE, "settings-redesign.css"), "utf8");

/** The inside of `<template id="...">` in one of this folder's HTML files. */
function tpl(file: string, id: string): string {
  const src = readFileSync(path.join(HERE, file), "utf8");
  const m = src.match(new RegExp(`<template id="${id}">([\\s\\S]*?)</template>`));
  if (!m) throw new Error(`no template ${id} in ${file}`);
  return m[1]!;
}

const IDENTITY = { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null };
const PERSONAL = {
  id: "a1", label: "Personal", colour: "#9d7dfc", icon: "user", config_dir: "", chrome_profile_dir: "", email: "joe@example.com",
  org_uuid: "o", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z", fleet_eligible: false, kind: "subscription",
};
const INVOKE = {
  list_accounts: [PERSONAL], get_settings: { theme: "void", default_account_id: "a1" }, get_account_identity: IDENTITY,
  get_auth_state_map: {}, get_terminal_identity: null, list_api_keys: [], get_api_credit_status: {},
  harness_agy_installed: false, harness_codex_installed: false,
};

/** Hides the dev build's banner, adds the redesign's own rules, waits for fonts. */
async function prep(page: Page): Promise<void> {
  await page.addStyleTag({ content: `#test-build-banner{display:none !important}\n${CSS}` });
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(HERE, `${name}.png`) });

async function openDesktop(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1366, height: 900 });
  await mountView(page, { view: "settings-accounts", invoke: INVOKE });
  await page.locator(".acc-row").first().waitFor();
  await prep(page);
}

async function mount(page: Page, html: string): Promise<void> {
  await page.evaluate((h) => document.body.insertAdjacentHTML("beforeend", h), html);
}

test("desktop: Accounts page", async ({ page }) => {
  await openDesktop(page);
  await mount(page, tpl("desktop-accounts.html", "state"));
  await settle(page);
  await shot(page, "desktop-accounts");
});

test("desktop: Add account modal", async ({ page }) => {
  await openDesktop(page);
  await mount(page, tpl("desktop-accounts.html", "state"));
  await mount(page, tpl("add-account.html", "state"));
  await settle(page);
  await shot(page, "add-account-claude");

  await page.locator(".aem-overlay .srd-kind .ccs-trigger").click();
  await page.locator(".ccs-pop").waitFor();
  await settle(page);
  await shot(page, "add-account-kinds");
  await page.keyboard.press("Escape");

  await page.evaluate(() => document.querySelector(".aem-overlay")?.remove());
  await mount(page, tpl("add-account.html", "state-chatgpt"));
  await settle(page);
  await shot(page, "add-account-chatgpt");
});

test("desktop: Models and effort page", async ({ page }) => {
  await openDesktop(page);
  // Tall enough that the whole table and its fold are in one picture.
  await page.setViewportSize({ width: 1366, height: 1240 });
  await mount(page, tpl("desktop-models.html", "state"));
  await settle(page);
  await shot(page, "desktop-models");
});

async function openPhone(page: Page, view: string): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await mountViewPhone(page, { view, invoke: INVOKE });
}

test("phone: the section list", async ({ page }) => {
  await openPhone(page, "settings");
  await page.locator(".view-settings .kit-nav-row").first().waitFor();
  await prep(page);
  await page.evaluate((h) => {
    const section = [...document.querySelectorAll(".view-settings .kit-section")]
      .find((s) => s.querySelector(".kit-section-title")?.textContent?.trim() === "Accounts");
    if (!section) throw new Error("no Accounts section on the phone list");
    section.outerHTML = h;
  }, tpl("phone.html", "list"));
  await settle(page);
  await shot(page, "phone-list");
});

for (const [id, title] of [["accounts", "Accounts"], ["models", "Models & effort"]] as const) {
  test(`phone: ${title} page`, async ({ page }) => {
    await openPhone(page, "settings-accounts");
    // Only the page frame is kept (its body is replaced), so the frame is all this waits for; the
    // phone's list load may settle late, so give it a moment before the body is swapped.
    await page.locator(".view-settings-accounts .view-body-inner").waitFor();
    await page.waitForTimeout(1500);
    await prep(page);
    await page.evaluate(({ h, t }) => {
      const view = document.querySelector(".view-settings-accounts")!;
      view.querySelector(".view-header h2")!.textContent = t;
      view.querySelector(".view-body-inner")!.innerHTML = h;
    }, { h: tpl("phone.html", id), t: title });
    await settle(page);
    await shot(page, `phone-${id}`);
  });
}
