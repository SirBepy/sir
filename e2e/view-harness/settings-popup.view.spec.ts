// asserts: src/shared/settings-popup.ts, src/shared/settings-popup.css, src/views/settings/settings-nav.ts, src/views/command-palette/settings-index.ts, src/shared/app-rail.ts, src/shared/navigation.ts, src/router.ts, src/views/settings/settings.ts, src/views/settings/ui.ts, src/views/settings/subviews/models-providers/models-providers.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { expect, test, type Page } from "@playwright/test";
import { fireEvent, mountView, mountViewPhone } from "./harness";
import { shotDir } from "./shot-dir";

// Settings in the Chats window is a full-screen page over the chat: search and the
// section list on the left, the open section on the right (Joe's Settings redesign,
// 2026-12-25, docs/design/settings-redesign/desktop-accounts.png). Real clicks on the
// real rail and the real sidebar, against the real router.

const SHOT_DIR = shotDir();

const INVOKE = {
  list_accounts: [],
  get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
  get_auth_state_map: {},
  get_terminal_identity: null,
  list_api_keys: [],
  get_api_credit_status: {},
  get_app_version: "0.2.137",
  list_machines: { self: { machine_id: "m0", label: "Desktop", os: "windows" }, peers: [] },
  list_remote_devices: [],
  remote_access_status: { enabled: false },
  remote_access_qr: { svg: "<svg width='80' height='80'></svg>", url: "http://x/pair", iroh: null },
  list_auto_accept: [],
  get_settings_load_notice: null,
  list_installed_skills: [],
  list_projects: [],
};

/** The Chats window with a stand-in chat view underneath, and the standalone rail
 *  mounted the way boot does. */
async function mountChats(
  page: Page,
  size = { width: 1280, height: 800 },
  invoke: Record<string, unknown> = INVOKE,
): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, { view: "blank", invoke });
  await page.evaluate(async () => {
    document.body.classList.add("chats-window-mode");
    const chat = document.createElement("main");
    chat.id = "fake-chat";
    chat.style.cssText = "position:fixed;inset:0 44px 0 0;background:#14141c";
    chat.textContent = "chat";
    document.body.appendChild(chat);
    (await import("/shared/navigation.ts")).setActiveView("sessions");
    const rail = await import("/shared/app-rail.ts");
    rail.mountAppRail();
    rail.syncAppRail("sessions");
  });
}

const popup = (page: Page) => page.locator(".settings-page");
const backdrop = (page: Page) => page.locator(".settings-page-host");
const navItem = (page: Page, route: string) => popup(page).locator(`.sp-ni[data-go="${route}"]`);
const railSettings = (page: Page) => page.locator('#app-rail [data-rail-go="settings"]');

async function openFromRail(page: Page): Promise<void> {
  await railSettings(page).click();
  await expect(popup(page)).toBeVisible();
  // The Settings root is the sidebar here, so the page opens on a section.
  await expect(popup(page).locator(".settings-popup-view .view")).toHaveCount(1);
}

test("the rail's Settings opens a full-screen page over the chat, which stays where it was, on the first section", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);

  // The host, not the card: the card grows in from a hair under full size.
  const box = (await backdrop(page).boundingBox())!;
  expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([0, 0, 1280, 800]);
  const nav = (await popup(page).locator(".sp-nav").boundingBox())!;
  expect(Math.round(nav.width)).toBe(232);
  await expect(popup(page).locator(".sp-search-input")).toBeVisible();
  await expect(popup(page).locator(".view-settings-appearance")).toHaveCount(1);
  await expect(navItem(page, "settings-appearance")).toHaveClass(/\bon\b/);
  // No back arrow to a Settings root: the sidebar is the way between sections.
  await expect(popup(page).locator(".back-to-settings")).toBeHidden();

  const bd = await backdrop(page).evaluate((el) => {
    const cs = getComputedStyle(el);
    return { z: Number(cs.zIndex), opaque: cs.backgroundColor !== "rgba(0, 0, 0, 0)" };
  });
  expect(bd.z).toBeGreaterThanOrEqual(2500);
  expect(bd.opaque).toBe(true);

  // The chat view is untouched: still mounted, still the active view, and Settings
  // did not render into the router's mount point.
  await expect(page.locator("#fake-chat")).toBeAttached();
  expect(await page.evaluate(async () => (await import("/shared/navigation.ts")).getActiveView())).toBe("sessions");
  await expect(page.locator("#app .view")).toHaveCount(0);
  await expect(railSettings(page)).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: `${SHOT_DIR}/settings-page-appearance.png` });
});

test("a sidebar section opens in the page and lights up, and Settings reopens on the last one", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);

  await navItem(page, "settings-feed").click();
  await expect(popup(page).locator(".view-settings-feed")).toHaveCount(1);
  await expect(popup(page).locator(".view-settings-appearance")).toHaveCount(0);
  await expect(navItem(page, "settings-feed")).toHaveAttribute("aria-current", "page");
  await expect(navItem(page, "settings-appearance")).not.toHaveClass(/\bon\b/);
  await expect(page.locator("#app .view")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);
  await railSettings(page).click();
  await expect(popup(page).locator(".view-settings-feed")).toHaveCount(1);
});

test("search finds a section by a row inside it, Enter opens it, and nothing found says so", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  const search = popup(page).locator(".sp-search-input");

  await search.fill("mute");
  await expect(popup(page).locator(".sp-ni")).toHaveCount(1);
  await expect(navItem(page, "settings-notifications").locator("small")).toContainText("Mute all notifications");
  await page.screenshot({ path: `${SHOT_DIR}/settings-page-search.png` });
  await search.press("Enter");
  await expect(popup(page).locator(".view-settings-notifications")).toHaveCount(1);
  // Enter opened a section; the field kept its query and the page stays open.
  await expect(popup(page)).toBeVisible();

  await search.fill("zzzz");
  await expect(popup(page).locator(".sp-ni")).toHaveCount(0);
  await expect(popup(page).locator(".sp-empty")).toBeVisible();
});

test("Skills, whose header has a burger, gets a back arrow in the page that returns to Settings", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  // No Settings row leads to Skills any more: a skill chip opens a skill, and its Back arrow lands here.
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("skills"));
  await expect(popup(page).locator(".view-skills")).toHaveCount(1);
  await expect(popup(page).locator(".view-header .burger")).toBeHidden();

  await popup(page).locator(".settings-popup-back").click();
  await expect(popup(page).locator(".view-settings-appearance")).toHaveCount(1);
  await expect(popup(page).locator(".settings-popup-back")).toBeHidden();
});

test("the X and Escape each close it; a click on the page does not", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await popup(page).locator(".settings-popup-view .view-header h2").click();
  await expect(popup(page)).toBeVisible();

  await popup(page).locator(".settings-popup-close").click();
  await expect(popup(page)).toHaveCount(0);
  await expect(backdrop(page)).toHaveCount(0);

  await openFromRail(page);
  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);

  // Closing leaves the chat as it was and un-presses the rail.
  await expect(page.locator("#fake-chat")).toBeAttached();
  await expect(railSettings(page)).toHaveAttribute("aria-pressed", "false");
});

test("a section that takes a while to load shows its title and quiet rows, never a blank pane", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    (await import("/router.ts")).registerView("settings-feed", async (root: HTMLElement) => {
      await new Promise((r) => setTimeout(r, 900));
      root.innerHTML = '<div class="view view-settings-feed"><div class="view-header"><h2>Feed</h2></div></div>';
    });
  });
  await openFromRail(page);
  await navItem(page, "settings-feed").click();
  const loading = popup(page).locator(".sp-loading");
  await expect(loading).toHaveClass(/\bon\b/);
  await expect(loading).toBeVisible();
  await expect(loading.locator("h2")).toHaveText("Feed");
  await expect(loading.locator(".v-skeleton").first()).toBeVisible();
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${SHOT_DIR}/settings-page-loading.png` });

  await expect(popup(page).locator(".view-settings-feed")).toHaveCount(1);
  await expect(loading).not.toHaveClass(/\bon\b/);
  await expect(loading).toBeHidden();
});

test("a section that fails to load says so instead of leaving its loading rows up", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    (await import("/router.ts")).registerView("settings-feed", async () => {
      await new Promise((r) => setTimeout(r, 200));
      throw new Error("stand-in load failure");
    });
  });
  await openFromRail(page);
  await navItem(page, "settings-feed").click();
  const loading = popup(page).locator(".sp-loading");
  await expect(popup(page).locator(".sp-load-failed .view-header h2")).toHaveText("Feed");
  await expect(popup(page).locator(".sp-load-failed-text")).toBeVisible();
  await expect(loading).not.toHaveClass(/\bon\b/);
  // The list still opens another section.
  await navItem(page, "settings-notifications").click();
  await expect(popup(page).locator(".sp-load-failed")).toHaveCount(0);
});

test("the page keeps its layout while it fades out on close", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  // The box model, not the bounding box: the fade's small scale moves the box. Read
  // before and mid-fade in one evaluate, inside the 160ms the leaving page stays.
  const [before, during] = await page.evaluate(async () => {
    const layout = (s: string) => {
      const header = document.querySelector<HTMLElement>(`${s} .settings-popup-view .view-header`)!;
      const body = document.querySelector<HTMLElement>(`${s} .settings-popup-view .view-body`)!;
      const h = getComputedStyle(header);
      return [h.paddingLeft, h.paddingRight, h.minHeight, getComputedStyle(body).padding];
    };
    const { closeSettingsPopup } = await import("/shared/settings-popup.ts");
    const b = layout(".settings-page-host");
    closeSettingsPopup();
    return [b, layout(".settings-page-host.closing")];
  });
  expect(during).toEqual(before);
  await expect(backdrop(page)).toHaveCount(0);
});

// The chat stays mounted under the popup, so its document-level key handlers stay live:
// the keys typed at the popup must not reach them.
test("Escape on the popup leaves a permission card waiting behind it, and the next Escape reaches the card", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    const pc = await import("/views/sessions/permission-modal/permission-card.ts");
    pc.showPermissionCard({ id: "p-1", session_id: "s1", tool_name: "Bash", input: { command: "ls" } } as never);
  });
  await expect(page.locator(".prompt-card")).toHaveCount(1);
  await openFromRail(page);

  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);
  await expect(page.locator(".prompt-card")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(page.locator(".prompt-card")).toHaveCount(0);
});

test("Escape on the popup leaves a secret request waiting behind it", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    const sc = await import("/views/sessions/permission-modal/secret-card.ts");
    sc.showSecretCard({ id: "sec-1", session_id: "s1", label: "API key", key: "API_KEY", file: "C:/x/.env" });
  });
  await expect(page.locator(".prompt-card")).toHaveCount(1);
  await openFromRail(page);

  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);
  await expect(page.locator(".prompt-card")).toHaveCount(1);
});

test("Ctrl+Enter inside the popup does not submit a question card waiting behind it", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    await qm.showQuestionCard({
      id: "q-1",
      questions: [{ question: "Proceed?", options: [{ label: "Yes" }, { label: "No" }] }] as never,
    });
  });
  await expect(page.locator(".prompt-card")).toHaveCount(1);
  await page.locator('.prompt-card .prompt-panel[data-panel="0"] input[data-label="Yes"]').click();
  await openFromRail(page);

  await page.keyboard.press("Control+Enter");
  await expect(popup(page)).toBeVisible();
  // submit() on a single question removes the card, so give it a beat to have happened.
  await page.waitForTimeout(150);
  await expect(page.locator(".prompt-card")).toHaveCount(1);
});

test("Escape on the popup does not close Code mode under it", async ({ page }) => {
  await mountChats(page);
  const closes = await page.evaluate(async () => {
    const { createHandleKey } = await import("/views/sessions/code-mode/events.ts");
    let closed = 0;
    const handler = createHandleKey({
      root: document.createElement("div"),
      hooks: {},
      phone: false,
      menuOpen: false,
      branchOpen: false,
      close: () => { closed++; },
    } as never);
    document.addEventListener("keydown", handler, true);
    (await import("/shared/navigation.ts")).showView("settings");
    await new Promise((r) => setTimeout(r, 200));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return closed;
  });
  expect(closes).toBe(0);
  await expect(popup(page)).toHaveCount(0);
});

// The rail's buttons sit in the document behind the dimmed chat, so a Tab that walks off
// the popup's last control would land on them.
test("Tab and Shift+Tab cycle inside the popup and never reach the rail behind it", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  const inPopup = () => page.evaluate(() => !!document.activeElement?.closest(".settings-page"));
  const focusables = await popup(page).locator("button, input, select, textarea, a[href], [tabindex]:not([tabindex='-1'])").count();

  for (let i = 0; i < focusables + 4; i++) {
    await page.keyboard.press("Tab");
    expect(await inPopup(), `Tab #${i + 1} left the popup`).toBe(true);
  }
  for (let i = 0; i < focusables + 4; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await inPopup(), `Shift+Tab #${i + 1} left the popup`).toBe(true);
  }

  // From the card itself (where open() leaves focus) Shift+Tab wraps to the last control.
  await popup(page).evaluate((el) => el.focus());
  await page.keyboard.press("Shift+Tab");
  expect(await inPopup()).toBe(true);
});

test("Tab inside an Add account wizard opened from the popup is left to the wizard", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings-accounts"));
  await popup(page).locator("#acc-add-btn").click();
  await page.locator("#aam-label").fill("Work");
  await page.locator(".aam-save").click();
  await expectOnTop(page, ".aaw-overlay .wizard");
  await page.locator(".aaw-overlay .wizard").evaluate((el) => {
    const first = el.querySelector<HTMLElement>("button, input, select, textarea");
    first?.focus();
  });
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest(".aaw-overlay"))).toBe(true);
});

// The popup leaves the active view as "sessions", so without the input lock a sessions-context
// shortcut (ctrl+o, ctrl+w) would act on the chat dimmed behind it.
test("a sessions-context shortcut does nothing while the popup is open, and works again once it closes", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    (window as any).__fired = 0;
    (await import("/shared/shortcuts.ts")).register("open-main-chat", () => { (window as any).__fired++; });
  });
  const fired = () => page.evaluate(() => (window as any).__fired as number);

  await page.keyboard.press("Control+o");
  expect(await fired()).toBe(1);

  await openFromRail(page);
  await page.keyboard.press("Control+o");
  await page.waitForTimeout(100);
  expect(await fired()).toBe(1);

  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);
  await page.keyboard.press("Control+o");
  expect(await fired()).toBe(2);
});

test("Escape inside a settings text field blurs it and keeps the popup open; the next Escape closes it", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await popup(page).evaluate((el) => {
    const input = document.createElement("input");
    input.type = "text";
    input.id = "probe-field";
    el.appendChild(input);
  });
  await page.locator("#probe-field").focus();

  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.id === "probe-field")).toBe(false);

  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);
});

// The input lock swallows every key whose target is outside the popup, and with focus on
// <body> that is every key, Tab included. So the popup must never leave focus resting there.
const focusInPopupControl = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    const card = document.querySelector(".settings-page");
    return !!a && !!card && a !== card && card.contains(a);
  });

test("Escape in a settings text field leaves focus on the popup, so Tab and Shift+Tab still reach its controls", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await popup(page).evaluate((el) => {
    const input = document.createElement("input");
    input.type = "text";
    input.id = "probe-field";
    el.appendChild(input);
  });
  await page.locator("#probe-field").focus();

  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeVisible();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  await page.keyboard.press("Tab");
  expect(await focusInPopupControl(page)).toBe(true);
  await popup(page).evaluate((el) => el.focus());
  await page.keyboard.press("Shift+Tab");
  expect(await focusInPopupControl(page)).toBe(true);
});

test("opening a settings page from the keyboard keeps focus in the popup, so Tab still reaches its controls", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await navItem(page, "settings-feed").focus();
  await page.keyboard.press("Enter");
  await expect(popup(page).locator(".view-settings-feed")).toHaveCount(1);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  await page.keyboard.press("Tab");
  expect(await focusInPopupControl(page)).toBe(true);
});

test("a settings page that re-renders and drops the focused control keeps focus in the popup", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await popup(page).evaluate((el) => {
    const btn = document.createElement("button");
    btn.id = "probe-btn";
    btn.textContent = "probe";
    el.appendChild(btn);
  });
  await page.locator("#probe-btn").focus();
  await popup(page).evaluate(() => document.getElementById("probe-btn")!.remove());
  await page.waitForTimeout(50);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  await page.keyboard.press("Tab");
  expect(await focusInPopupControl(page)).toBe(true);
});

// The popup's input lock must not swallow input meant for what the popup itself opens.
test("typing works in the edit account modal opened from the popup, and Escape closes that modal first", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await page.evaluate(async () => {
    const m = await import("/views/settings/subviews/accounts/edit-account-modal.ts");
    void m.openEditAccountModal({
      id: "acc1", label: "personal", colour: "#57b894", icon: "robot", config_dir: "", chrome_profile_dir: "",
      email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false, kind: "subscription",
    } as never);
  });
  const label = page.locator("#aem-label");
  await label.click();
  await label.press("End");
  await page.keyboard.type("Z");
  expect(await label.inputValue()).toMatch(/Z$/);

  await page.keyboard.press("Escape");
  await expect(page.locator(".aem-overlay")).toHaveCount(0);
  await expect(popup(page)).toBeVisible();
});

test("the device icon picker opened from the popup is keyboard-driven: it takes focus, Arrow keys move it", async ({ page }) => {
  await mountChats(page, undefined, {
    ...INVOKE,
    remote_access_status: { enabled: true },
    list_remote_devices: [{ id: "d1", name: "Pixel 8", created_at: 1760000000, last_used: 1760100000, kind: "phone" }],
  });
  await openFromRail(page);
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings-remote-access"));
  await popup(page).locator(".ra-icon-btn").first().click();
  const focusedInPicker = () => page.evaluate(() => document.activeElement?.closest(".ra-icon-pop") != null);
  expect(await focusedInPicker()).toBe(true);
  const before = await page.evaluate(() => document.activeElement?.getAttribute("data-icon") ?? "auto");
  await page.keyboard.press("ArrowDown");
  const after = await page.evaluate(() => document.activeElement?.getAttribute("data-icon") ?? "auto");
  expect(after).not.toBe(before);
  expect(await focusedInPicker()).toBe(true);
});

/** What a click at the centre of `selector` would land on is inside it, so the
 *  popup's backdrop is not covering it. */
async function expectOnTop(page: Page, selector: string): Promise<void> {
  await expect(page.locator(selector).first()).toBeVisible();
  const onTop = await page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });
  expect(onTop, `${selector} is under the popup`).toBe(true);
}

// Each of these is appended to <body>, outside the popup's stacking context.
test("the Add account wizard opened from the popup lands on top of it", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings-accounts"));
  await popup(page).locator("#acc-add-btn").click();
  await page.locator("#aam-label").fill("Work");
  await page.locator(".aam-save").click();
  await expectOnTop(page, ".aaw-overlay .wizard");
  await expect(popup(page)).toBeAttached();
});

test("the edit account modal opened from the popup lands on top of it", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await page.evaluate(async () => {
    const m = await import("/views/settings/subviews/accounts/edit-account-modal.ts");
    void m.openEditAccountModal({ id: "a1", name: "Work", kind: "subscription", config_dir: "C:/x" } as never);
  });
  await expectOnTop(page, ".aem-overlay");
});

test("the device icon picker opened from the popup lands on top of it", async ({ page }) => {
  await mountChats(page, undefined, {
    ...INVOKE,
    remote_access_status: { enabled: true },
    list_remote_devices: [{ id: "d1", name: "Pixel 8", created_at: 1760000000, last_used: 1760100000, kind: "phone" }],
  });
  await openFromRail(page);
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings-remote-access"));
  await popup(page).locator(".ra-icon-btn").first().click();
  await expectOnTop(page, ".ra-icon-pop");
});

test("a settings row's info tooltip shows above the popup", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings-usage-meter"));
  // Scrolling an icon into view dismisses the tooltip, so bring it in first and then hover.
  const icon = popup(page).locator(".info-icon").first();
  await icon.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await icon.hover();
  const tip = page.locator(".cc-row-tip");
  await expect(tip).toBeVisible();
  const z = await tip.evaluate((el) => Number(getComputedStyle(el).zIndex));
  const popupZ = await backdrop(page).evaluate((el) => Number(getComputedStyle(el).zIndex));
  expect(z).toBeGreaterThan(popupZ);
});

test("closing, and moving to another page, call the shown view's teardown", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    // A stand-in first section with a teardown we can count; the next section is the real one.
    (window as any).__torn = 0;
    (await import("/router.ts")).registerView("settings-appearance", (root: HTMLElement) => {
      root.innerHTML = '<div class="view view-settings-appearance"><div class="view-header"><h2>Appearance</h2></div></div>';
      return () => { (window as any).__torn++; };
    });
  });
  await openFromRail(page);
  await expect(popup(page).locator(".view-settings-appearance")).toHaveCount(1);
  await page.evaluate(async () => (window as any).navigateTo("settings-feed"));
  await expect(popup(page).locator(".view-settings-feed")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__torn)).toBe(1);

  await page.evaluate(async () => (window as any).navigateTo("settings-appearance"));
  await expect(popup(page).locator(".view-settings-appearance")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-page-host")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__torn)).toBe(2);
});

test("the pressed rail entry closes it when clicked again", async ({ page }) => {
  await mountChats(page);
  await openFromRail(page);
  // The backdrop covers the rail, so deliver the click straight to the entry.
  await railSettings(page).dispatchEvent("click");
  await expect(popup(page)).toHaveCount(0);
});

test("the accounts route opens the page straight on the accounts section", async ({ page }) => {
  // The agreed picture's size (docs/design/settings-redesign/desktop-accounts.png), for the side by side.
  await mountChats(page, { width: 1366, height: 900 }, {
    ...INVOKE,
    list_accounts: [{
      id: "a1", label: "Personal", colour: "#9d7dfc", icon: "user", config_dir: "", chrome_profile_dir: "", email: "joe@example.com",
      org_uuid: "o", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z", fleet_eligible: false, kind: "subscription",
    }],
    get_settings: { theme: "void", default_account_id: "a1" },
  });
  await fireEvent(page, "navigate-to-settings-accounts", [null]);
  await expect(popup(page).locator(".view-settings-accounts")).toHaveCount(1);
  await expect(navItem(page, "settings-accounts")).toHaveClass(/\bon\b/);
  await expect(popup(page).locator(".back-to-settings")).toBeHidden();
  await expect(page.locator("#app .view")).toHaveCount(0);
  await popup(page).locator(".acc-row").first().waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOT_DIR}/settings-page-accounts.png` });
});

test("on the phone Settings stays its list, then a page with a back arrow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mountViewPhone(page, { view: "settings", invoke: INVOKE });
  await expect(page.locator("#app .view-settings .kit-nav-row").first()).toBeVisible();
  await expect(page.locator(".settings-page-host")).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOT_DIR}/settings-phone-list.png` });

  await page.locator("#app .kit-nav-row", { hasText: "Accounts" }).click();
  await expect(page.locator("#app .view-settings-accounts")).toHaveCount(1);
  await expect(page.locator("#app .view-settings-accounts .back-to-settings")).toBeVisible();
  await expect(page.locator(".settings-page-host")).toHaveCount(0);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOT_DIR}/settings-phone-accounts.png` });
});

test("in a short window the section list and the section each scroll inside the page", async ({ page }) => {
  await mountChats(page, { width: 1280, height: 500 });
  await openFromRail(page);
  await navItem(page, "settings-notifications").click();
  await expect(popup(page).locator(".view-settings-notifications")).toHaveCount(1);
  const box = (await popup(page).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(500);
  const nav = await popup(page).locator(".sp-nav").evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(nav.scroll).toBeGreaterThan(nav.client);
  const body = await popup(page).locator(".view-settings-notifications .view-body").evaluate((el) => ({
    scroll: el.scrollHeight, client: el.clientHeight,
  }));
  expect(body.scroll).toBeGreaterThan(body.client);
  // Not the page: the window itself does not scroll.
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
});

test("the role sheet is a side panel at the page's right; Escape and a click beside it close only the panel", async ({ page }) => {
  await mountChats(page, { width: 1280, height: 800 }, {
    ...INVOKE,
    list_accounts: [{
      id: "acct-sub", label: "Claude personal", colour: "#d97757", icon: "sparkle", config_dir: "", chrome_profile_dir: "",
      email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
      fleet_eligible: false, kind: "subscription",
    }],
    get_settings: { theme: "void", routing: { groups: {} }, default_account_id: "acct-sub" },
    get_provider_usage: { usage: {}, tokens: {} },
  });
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings-models"));
  await popup(page).locator(".mp-row-go").first().click();
  const sheet = popup(page).locator("#mp-sheet");
  await expect(sheet).toHaveClass(/\bopen\b/);
  await page.waitForTimeout(400);
  const sb = (await sheet.boundingBox())!;
  expect(Math.round(sb.width)).toBe(480);
  expect(Math.round(sb.x + sb.width)).toBe(1280);
  // The page stays in view beside it, dimmed.
  const pageOpacity = await popup(page).locator("#mp-page").evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(pageOpacity).toBeGreaterThan(0.3);
  expect(pageOpacity).toBeLessThan(1);
  await page.screenshot({ path: `${SHOT_DIR}/settings-page-role-panel.png` });

  await page.keyboard.press("Escape");
  await expect(sheet).not.toHaveClass(/\bopen\b/);
  await expect(popup(page)).toBeVisible();

  await popup(page).locator(".mp-row-go").first().click();
  await expect(sheet).toHaveClass(/\bopen\b/);
  await page.mouse.click(500, 400);
  await expect(sheet).not.toHaveClass(/\bopen\b/);
  await expect(popup(page)).toBeVisible();
});

test("opening it leaves an open Dashboard panel as it is; navigating to another screen closes it", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => (await import("/shared/global-panel.ts")).setGlobalPanel("dashboard"));
  await openFromRail(page);
  expect(await page.evaluate(async () => (await import("/shared/global-panel.ts")).getGlobalPanel())).toBe("dashboard");

  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("sessions"));
  await expect(popup(page)).toHaveCount(0);
});

test("outside the Chats window Settings stays the full-screen view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "blank", invoke: INVOKE });
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("settings"));
  await expect(page.locator("#app .view-settings")).toHaveCount(1);
  await expect(popup(page)).toHaveCount(0);

  await page.locator("#app .kit-nav-row", { hasText: "Appearance" }).click();
  await expect(page.locator("#app .view-settings-appearance")).toHaveCount(1);
  await expect(popup(page)).toHaveCount(0);
});
// Checked 2026-12-15 (selectHtml now emits cc-select): nothing this spec asserts changed.
// Rechecked 2026-12-15 (settings selects became cc-select): this contract is unchanged, and it passes.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// pc-2007 round 2: reviewed and rerun after the router's render-failure and late-teardown fixes; this spec's contract holds.

// pc-2007 P6: re-checked against the bar-screen slide transition (router.ts, phone-nav.css); contract unchanged.
// Reviewed 2026-12-17 (pc-2007 round 7: the router gains the swipe's mount-ahead and paging hooks): what this spec asserts is unchanged, run after it and passing.
// Checked after the mode popup, the Mode shortcut and Settings > Modes landed: this spec's contract still holds.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (the phone's Settings moved from the bottom bar into the ⋮ sheet, the phone Settings index gained a back arrow to Jarvis, the recorder's bar place is off): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2027-01-01 (Power & startup is desktop-only and draws no Gaming toggle; remote-access uses the shared escapeHtml): nothing this spec asserts changed.
// Reviewed with the phone settings writes (setting-write.ts): this spec's contract still holds.
