// asserts: src/views/sessions/chats-by-project.ts, src/views/sessions/chats-by-project.css, src/views/sessions/mobile-header-merge.ts
import { test, expect } from "@playwright/test";
import { capture, mountView, mountViewPhone, sessionInstance, SESSIONS_BASE_INVOKE } from "./harness";

// "Chats by project": the "N chats" half of the shutdown pill lists the open chats under their
// project; the phone has no pill and no button for the list.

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

test.describe("view-harness / chats by project", () => {
  test("the pill's chat count opens the open chats under their project", async ({ page }) => {
    await mountView(page, { view: "sessions", invoke: INVOKE });
    const count = page.locator("[data-when-done-count]");
    await expect(count).toHaveText("5 chats");
    await count.click();

    const list = page.locator(".cbp-popover");
    await expect(list.locator(".cbp-project .cbp-name")).toHaveText(["alpha", "beta"]);
    await expect(list.locator(".cbp-chat .cbp-name")).toHaveText(["Main chat", "Sleep when done", "Fix login test", "Review the diff", "Solo chat"]);
    await expect(list).not.toContainText("Old finished job");
    await capture(page, "chats-by-project-desktop");

    await list.locator("[data-cbp-more]").click();
    await expect(list.locator(".cbp-chat .cbp-name")).toContainText(["Build the recap", "Release after this batch"]);
    await expect(list).toBeVisible();
    await capture(page, "chats-by-project-desktop-expanded");

    // The other half of the pill still opens the postpone card.
    await page.locator("[data-when-done-chip]").click();
    await expect(page.locator(".when-done-popover")).toBeVisible();
    await expect(page.locator(".cbp-popover")).toHaveCount(0);
  });

  test("the copy that fades out keeps the list's width", async ({ page }) => {
    await mountView(page, { view: "sessions", invoke: INVOKE });
    await page.locator("[data-when-done-count]").click();
    await expect(page.locator(".cbp-popover")).toBeVisible();
    // Read in the same task as the close, before the 150ms fade can remove the copy.
    const [open, leaving] = await page.evaluate(() => {
      const width = document.querySelector<HTMLElement>(".cbp-popover")!.offsetWidth;
      document.querySelector<HTMLElement>("[data-when-done-count]")!.click();
      return [width, document.querySelector<HTMLElement>(".cbp-leaving")!.offsetWidth];
    });
    expect(leaving).toBe(open);
  });

  test("a click on a chat closes the list and opens it", async ({ page }) => {
    await mountView(page, { view: "sessions", invoke: INVOKE });
    await page.locator("[data-when-done-count]").click();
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
  });
});

// Reviewed 2026-12-11 (shared reduced-motion helper, dead .mp-lvl i rule): nothing this spec asserts changed, and it passes.
