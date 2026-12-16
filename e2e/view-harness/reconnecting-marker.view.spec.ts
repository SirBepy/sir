// asserts: src/views/sessions/reconnecting-marker.ts
import { expect, test } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled } from "./harness";

// 2026-12-16: a release sub sat dead on "API Error: Can't reach the API server (ENOTFOUND)".
// The daemon now resends such a turn by itself (daemon/net_retry) and marks the row
// `reconnecting` meanwhile: one quiet line above the composer, no button, no card.
const DESKTOP = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 844 };

const RECONNECTING = sessionInstance({ name: "Release gate", reconnecting: true });

const invokeFor = (rows: ReturnType<typeof sessionInstance>[]) => ({
  ...SESSIONS_BASE_INVOKE,
  list_instances: rows,
  get_active_sessions: rows,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  list_previews: [],
  list_slash_commands: [],
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
});

test("a reconnecting chat shows one quiet line above its composer on desktop", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await mountView(page, { view: "sessions", invoke: invokeFor([RECONNECTING]) });
  await page.locator(`#sessions-list li[data-session-id='${RECONNECTING.session_id}']`).click();
  await waitForPaneSettled(page);

  const marker = page.locator("#session-pane .reconnecting-marker");
  await expect(marker).toBeVisible();
  await expect(marker).toContainText("Reconnecting");
  await expect(page.locator("#session-pane .reconnecting-marker button")).toHaveCount(0);
  await expect(page.locator("#session-pane .frozen-limit-strip")).toHaveCount(0);
  // Above the composer, and small: a status line, not a banner.
  const m = (await marker.boundingBox())!;
  const composer = (await page.locator("#session-pane .composer-shell").boundingBox())!;
  expect(m.y + m.height).toBeLessThanOrEqual(composer.y + 1);
  expect(m.height).toBeLessThan(40);
  if (process.env.CC_SHOTS) await capture(page.locator("#session-pane"), "reconnecting-marker");
});

test("a chat that is not reconnecting has no marker", async ({ page }) => {
  const plain = sessionInstance({ name: "Release gate" });
  await page.setViewportSize(DESKTOP);
  await mountView(page, { view: "sessions", invoke: invokeFor([plain]) });
  await page.locator(`#sessions-list li[data-session-id='${plain.session_id}']`).click();
  await waitForPaneSettled(page);
  await expect(page.locator("#session-pane .reconnecting-marker")).toHaveCount(0);
});

test("the marker fits a phone screen", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mountViewPhone(page, { view: "sessions", invoke: invokeFor([RECONNECTING]) });
  await page.locator(`#sessions-list li[data-session-id='${RECONNECTING.session_id}']`).click();
  await waitForPaneSettled(page);
  const marker = page.locator("#session-pane .reconnecting-marker");
  await expect(marker).toBeVisible();
  const box = (await marker.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
  if (process.env.CC_SHOTS) await capture(page, "reconnecting-marker-phone");
});
