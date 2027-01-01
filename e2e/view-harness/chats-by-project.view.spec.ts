// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// asserts: src/views/sessions/chats-by-project.ts, src/views/sessions/chats-by-project.css, src/views/sessions/mobile-header-merge.ts, src/views/sessions/when-done-chip.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, sessionInstance, SESSIONS_BASE_INVOKE } from "./harness";

// "Chats by project": the rail countdown's card says "Waiting on N chats", and that line lists the
// open chats under their project; the phone has no countdown and no button for the list.

const sub = (id: string, name: string, over: Parameters<typeof sessionInstance>[0] = {}) =>
  sessionInstance({ session_id: id, name, subchat_of: "main", busy: true, awaiting: null, ...over });

const SESSIONS = [
  sessionInstance({ session_id: "main", name: "Planning", busy: true, awaiting: null }),
  sub("a", "Sleep when done"),
  sub("b", "Fix login test"),
  sub("c", "Build the recap", { busy: false }),
  sub("d", "Release after this batch", { busy: false }),
  sub("e", "Review the diff"),
  sub("f", "Old finished job", { busy: false, subchat_finished: true }),
  sessionInstance({ session_id: "solo", name: "Solo chat", project_id: "p2", cwd: "C:/Projects/beta", busy: true, awaiting: null }),
];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS,
  list_subchats_on: ["main"],
  list_projects: [{ id: "p1", path: "C:/Projects/alpha", name: "alpha", main_chat_id: "main" }],
  get_sub_brief: { brief: null },
  get_when_done_state: {
    action: "shutdown",
    phase: "watching",
    countdown_remaining_secs: null,
    waiting_on: ["main", "a", "b", "e", "solo"],
    gave_up_reason: null,
    snoozed_until_unix_ms: null,
  },
};

/** The Chats window's standalone rail, mounted the way boot does, with the countdown at its foot. */
async function mountRail(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: INVOKE });
  await page.evaluate(async () => {
    document.body.classList.add("chats-window-mode");
    (await import("/shared/app-rail.ts")).mountAppRail();
  });
}

/** Opens the countdown's card and its "Waiting on N chats" line. */
async function openList(page: Page): Promise<void> {
  await page.locator("#app-rail [data-when-done-chip]").click();
  await page.locator(".when-done-popover [data-wd-chats]").click();
}

test.describe("view-harness / chats by project", () => {
  test("the countdown card's chat count opens the open chats under their project", async ({ page }) => {
    await mountRail(page);
    await page.locator("#app-rail [data-when-done-chip]").click();
    const count = page.locator(".when-done-popover [data-wd-chats]");
    await expect(count).toHaveText("Waiting on 5 chats");
    await count.click();
    await expect(page.locator(".when-done-popover")).toHaveCount(0);

    const list = page.locator(".cbp-popover");
    await expect(list.locator(".cbp-project .cbp-name")).toHaveText(["alpha", "beta"]);
    await expect(list.locator(".cbp-chat .cbp-name")).toHaveText(["Main chat", "Sleep when done", "Fix login test", "Review the diff", "Solo chat"]);
    await expect(list).not.toContainText("Old finished job");
    await capture(page, "chats-by-project-desktop");

    await list.locator("[data-cbp-more]").click();
    await expect(list.locator(".cbp-chat .cbp-name")).toContainText(["Build the recap", "Release after this batch"]);
    await expect(list).toBeVisible();
    await capture(page, "chats-by-project-desktop-expanded");

    // The countdown itself still opens the postpone card.
    await page.locator("#app-rail [data-when-done-chip]").click();
    await expect(page.locator(".when-done-popover")).toBeVisible();
    await expect(page.locator(".cbp-popover")).toHaveCount(0);
  });

  test("the copy that fades out keeps the list's width", async ({ page }) => {
    await mountRail(page);
    await openList(page);
    await expect(page.locator(".cbp-popover")).toBeVisible();
    // Read in the same task as the close, before the 150ms fade can remove the copy.
    const [open, leaving] = await page.evaluate(async () => {
      const cbp = await import("/views/sessions/chats-by-project.ts");
      const width = document.querySelector<HTMLElement>(".cbp-popover")!.offsetWidth;
      cbp.closeChatsByProjectPopover();
      return [width, document.querySelector<HTMLElement>(".cbp-leaving")!.offsetWidth];
    });
    expect(leaving).toBe(open);
  });

  test("a click on a chat closes the list and opens it", async ({ page }) => {
    await mountRail(page);
    await openList(page);
    await page.locator('.cbp-popover .cbp-chat [data-cbp-open="solo"]').click();
    await expect(page.locator(".cbp-popover")).toHaveCount(0);
    await expect(page.locator(".session-header")).toContainText("Solo chat");
  });

  test("the phone header has no chats-by-project button", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator("#viewMoreBtn")).toHaveCount(1);
    await expect(page.locator("#chatsByProjectBtn")).toHaveCount(0);
    await expect(page.locator("[data-when-done-count]")).toHaveCount(0);
    await expect(page.locator("[data-when-done-chip]")).toHaveCount(0);
  });
});

// Reviewed 2026-12-11 (shared reduced-motion helper, dead .mp-lvl i rule): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
