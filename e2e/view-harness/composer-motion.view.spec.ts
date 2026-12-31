import { expect, test, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE } from "./harness";
import { conductorHistory, conductorSnapshot } from "./project-dashboard-fixtures";

// pc-1901: the shared message box moves when something in it changes. A removed attachment chip
// narrows away in its old slot (a ghost copy, because the strip is rebuilt on every render) and the
// field's height follows its content instead of jumping; under prefers-reduced-motion the chip fades
// and the height jumps.
// asserts: src/shared/chat/composer.css, src/shared/chat/composer-field.ts, src/shared/chat/attachment-exit.ts, src/shared/chat/composer-attachments.ts

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const BAR = "#session-pane .session-composer > .composer-row";
const field = (page: Page) => page.locator(`${BAR} .composer-input-wrap`);
const strip = (page: Page) => page.locator(`${BAR} .composer-input-wrap > .composer-attachments`);
// A distinct trailing byte per file, so the composer does not drop a repeat as a duplicate.
const images = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `shot${i}.png`, mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.from([i])]) }));
const attach = (page: Page, n: number) => page.locator(`${BAR} .composer-file-input`).setInputFiles(images(n));

const INVOKE = {
  ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [],
  dashboard_list_targets: [], dashboard_snapshot: conductorSnapshot(), dashboard_history: conductorHistory(),
  paste_attachment: "C:/tmp/pasted.png",
};

async function openDraft(page: Page, phone: boolean): Promise<void> {
  if (phone) {
    await page.setViewportSize({ width: 390, height: 780 });
    // The phone sends its bytes in chunks on their own route; unanswered, every chip lands in its failed "Retry" state.
    await page.route("**/api/sessions/*/attachments/*", (route) => route.fulfill({ json: { status: "complete", path: "C:/tmp/pasted.png" } }));
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
  } else {
    await page.setViewportSize({ width: 1032, height: 900 });
    await mountView(page, { view: "sessions", invoke: INVOKE });
  }
  await page.waitForFunction(() => {
    document.querySelector(".view-sessions")?.setAttribute("data-mobile-pane", "chat");
    const pane = document.querySelector<HTMLElement>("#session-pane");
    return !!pane && pane.offsetParent !== null;
  });
  await page.evaluate(async () => {
    const flow = await import("/views/sessions/pending-flow.ts");
    const pane = document.querySelector<HTMLElement>("#session-pane")!;
    await flow.launchNewSession(
      pane,
      { path: "C:/Projects/alpha", name: "Alpha" },
      { model: "claude-opus-5", effort: "high", accountId: null, characterId: null, autoAccept: true },
    );
  });
  await field(page).waitFor();
}

// Records what the page does instead of racing a 150 ms animation: every Element.animate on the
// field, and every exit ghost that appears (with the animation its style resolves to).
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __rec: { heightAnims: number; ghosts: { name: string }[] } };
    w.__rec = { heightAnims: 0, ghosts: [] };
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
      if (this.classList.contains("composer-input-wrap")) w.__rec.heightAnims++;
      return orig.apply(this, args);
    };
    new MutationObserver((muts) => {
      for (const m of muts) m.addedNodes.forEach((n) => {
        if (n instanceof HTMLElement && n.classList.contains("attachment--leaving")) {
          w.__rec.ghosts.push({ name: getComputedStyle(n).animationName });
        }
      });
    }).observe(document.body, { childList: true, subtree: true });
  });
}
const rec = (page: Page) =>
  page.evaluate(() => (window as unknown as { __rec: { heightAnims: number; ghosts: { name: string }[] } }).__rec);

for (const [label, phone] of [["desktop", false], ["phone", true]] as const) {
  test(`removing a chip narrows it away and the field height follows, ${label}`, async ({ page }) => {
    await openDraft(page, phone);
    await watch(page);
    await attach(page, 3);
    await expect(strip(page).locator(".attachment")).toHaveCount(3);
    await expect(strip(page).locator(".attachment.uploading")).toHaveCount(0);
    await page.waitForTimeout(400);
    expect((await rec(page)).heightAnims).toBeGreaterThan(0);
    await capture(page, `composer-motion-${label}-three-chips`);

    const first = strip(page).locator(".attachment").first();
    await first.locator(".rm").click();
    await expect(strip(page).locator(".attachment:not(.attachment--leaving)")).toHaveCount(2);
    const r = await rec(page);
    expect(r.ghosts).toHaveLength(1);
    expect(r.ghosts[0]?.name).toBe("attachment-leave");

    // A still taken part-way through the exit: the ghost is held at 60 ms and the neighbours have
    // already moved over.
    const frozen = await page.evaluate(() => {
      const g = document.querySelector<HTMLElement>(".attachment--leaving");
      if (!g) return false;
      g.getAnimations().forEach((a) => { a.pause(); a.currentTime = 60; });
      return true;
    });
    if (frozen) await capture(page, `composer-motion-${label}-chip-mid-exit`);
    await page.evaluate(() => document.querySelectorAll(".attachment--leaving").forEach((g) => g.getAnimations().forEach((a) => a.finish())));
    await expect(page.locator(".attachment--leaving")).toHaveCount(0);
    await expect(strip(page).locator(".attachment")).toHaveCount(2);

    // The last chips leave too, and the strip's own height goes with the final one.
    await strip(page).locator(".attachment").first().locator(".rm").click();
    await strip(page).locator(".attachment").first().locator(".rm").click();
    await expect(page.locator(".attachment--leaving")).toHaveCount(0);
    await expect(strip(page).locator(".attachment")).toHaveCount(0);
  });

  test(`reduced motion: the chip fades, the field height jumps, ${label}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openDraft(page, phone);
    await watch(page);
    await attach(page, 2);
    await expect(strip(page).locator(".attachment")).toHaveCount(2);
    await expect(strip(page).locator(".attachment.uploading")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect((await rec(page)).heightAnims).toBe(0);

    await strip(page).locator(".attachment").first().locator(".rm").click();
    await expect(strip(page).locator(".attachment:not(.attachment--leaving)")).toHaveCount(1);
    const r = await rec(page);
    expect(r.ghosts).toHaveLength(1);
    expect(r.ghosts[0]?.name).toBe("attachment-leave-fade");
    await expect(page.locator(".attachment--leaving")).toHaveCount(0);
  });
}

test("the field's height animates when typed text wraps to a second line", async ({ page }) => {
  await openDraft(page, false);
  await watch(page);
  const box = page.locator(`${BAR} textarea`);
  await box.fill("one line");
  await page.waitForTimeout(300);
  const before = (await rec(page)).heightAnims;
  await box.fill("a much longer message that has to wrap onto several lines of the message box ".repeat(6));
  await page.waitForTimeout(400);
  expect((await rec(page)).heightAnims).toBeGreaterThan(before);
  await box.fill("one line");
  await page.waitForTimeout(400);
});
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Reviewed 2026-12-26 (the "+" menu gained Take a photo between Attach image and Attach file, opening a webcam dialog on a desktop and the camera app on a phone): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing.
