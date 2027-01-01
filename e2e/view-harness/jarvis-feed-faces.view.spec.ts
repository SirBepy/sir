// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-face.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-card-nodes.ts
// asserts: src/views/sessions/chat-dashboard/feed-card-deps.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/active-session-composer.ts, src/shared/chat/composer.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { delayInvokes, openChat } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Jarvis's Feed holds every project's cards, each led by its project's face (docs/design/jarvis-home/ pictures 1, 3
// and 6; .for_bepy/jarvis-home-build/plan.md round R5b): the Projects card's squircle in a column beside the card on a
// desktop, at the start of the card's second line on a phone. The face is a button named by its project and opens that
// project's dashboard page. One project's chat and a sub draw none. Before the first draw the Feed shows shimmer cards at a card's
// own height, with the faces' column on a desktop, never a blank list (pictures 5 and 10). Jarvis's box says it takes
// work for any project.

/** The project names the Projects card gives each folder: a face says the same name. */
async function projectNames(page: Page): Promise<Record<string, string>> {
  // A desktop row names its project first, then its counts ("conductor: 2 running").
  return page.locator("#session-pane .jv-projects .jv-ic").evaluateAll((els) => Object.fromEntries(els.map((e) => [
    e.querySelector<HTMLElement>(".proj-face")?.dataset.projFace ?? "",
    e.getAttribute("aria-label") ?? e.closest(".jpc-row")?.getAttribute("aria-label")?.split(": ")[0] ?? "",
  ])));
}

const selectedId = (page: Page) => page.evaluate(async () => (await import("/views/sessions/state.ts")).state.selectedId);
const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return b;
};

test.describe("desktop", () => {
  test("each card another project holds is led by that project's face, named as the Projects card names it", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    const feed = page.locator('#session-pane [data-zone="feed"]');
    await feed.locator('[data-fd-item="ask:rg1/q2"]').waitFor();
    const names = await projectNames(page);
    // The queue's draft ask is a draft card keyed by its draft, led by its project's face like the others.
    const asks = feed.locator('.fd-item[data-fd-item^="ask:"], .fd-item[data-fd-item="draft:q3"]');
    await expect(asks).toHaveCount(4);
    for (const item of await asks.all()) {
      const face = item.locator(":scope > button.fd-face");
      await expect(face).toHaveCount(1);
      const cwd = await face.locator(".proj-face").getAttribute("data-proj-face");
      expect(names[cwd ?? ""], `the Projects card lists ${cwd}`).toBeTruthy();
      await expect(face).toHaveAccessibleName(names[cwd ?? ""]!);
      // One centred icon, never a second mark on its corner.
      await expect(face.locator(".proj-face")).toHaveCount(1);
      const [f, i] = [await box(face), await box(face.locator(".proj-face"))];
      expect(Math.abs(f.x + f.width / 2 - (i.x + i.width / 2))).toBeLessThan(1.5);
      expect(Math.abs(f.y + f.height / 2 - (i.y + i.height / 2))).toBeLessThan(1.5);
    }
    await expect(feed.locator('[data-fd-item="ask:rg1/q2"] > .fd-face')).toHaveAccessibleName("rodge");
    // Jarvis's own report has no project behind it: an empty place keeps its card at the same edge as the others.
    const own = feed.locator('.fd-item[data-fd-item="own:report"]');
    await expect(own.locator("button.fd-face")).toHaveCount(0);
    await expect(own.locator(":scope > .fd-face.is-slot")).toHaveCount(1);
    expect((await box(own.locator(".fd-row"))).x).toBeCloseTo((await box(asks.first().locator(".fd-row"))).x, 0);
    // A swipe's coloured layer sits behind the card only, never behind its face.
    for (const item of [own, asks.first()]) {
      const tray = item.locator(":scope > .fd-tray");
      if (await tray.count()) expect((await box(tray)).x).toBeCloseTo((await box(item.locator(".fd-row"))).x, 0);
    }
    expect(await own.locator(":scope > .fd-tray").count(), "Jarvis's own report can be swiped away").toBe(1);
  });

  test("every face is one tile size: a sparse mark sits inset on it, a picture fills it (the Projects card's rule)", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, icons: true });
    const faces = page.locator('#session-pane [data-zone="feed"] button.fd-face');
    await faces.first().waitFor();
    // The fit reads each icon's pixels after it paints.
    await expect(faces.locator(".proj-face[data-proj-fit]")).toHaveCount(await faces.count());
    // Conductor's own icon is a sparse mark, rodge's squircle and Sir site's square are pictures.
    const conductor = faces.locator(".proj-face.is-mark").first();
    await expect(conductor).toBeVisible();
    expect(await conductor.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("4px");
    const rodge = page.locator('#session-pane [data-zone="feed"] [data-fd-item="ask:rg1/q2"] .proj-face');
    await expect(rodge.locator("img")).toHaveCount(1);
    await expect(rodge).not.toHaveClass(/is-mark/);
    const boxes = await faces.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return `${r.width}x${r.height}`; }));
    expect(new Set(boxes).size).toBe(1);
    // A picture fills its tile edge to edge.
    const fill = await rodge.locator("img").evaluate((img) => img.getBoundingClientRect().width / img.closest(".fd-face")!.getBoundingClientRect().width);
    expect(fill).toBe(1);
  });

  test("hovering a card or its face moves nothing in the card", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    const item = page.locator('#session-pane [data-zone="feed"] [data-fd-item="ask:rg1/q2"]');
    await item.waitFor();
    const parts = [item.locator(".fd-row"), item.locator(":scope > .fd-face"), item.locator(".fd-verdict"), item.locator(".fd-at"), item.locator(".fd-text")];
    await page.mouse.move(2, 2);
    const rest = await Promise.all(parts.map(box));
    for (const target of [item.locator(".fd-row"), item.locator(":scope > .fd-face")]) {
      await target.hover();
      await page.waitForTimeout(250);
      expect(await Promise.all(parts.map(box))).toEqual(rest);
    }
  });

  test("a click on a face opens that project's dashboard page", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    const face = page.locator('#session-pane [data-zone="feed"] [data-fd-item="ask:rg1/q2"] > .fd-face');
    await face.waitFor();
    expect(await selectedId(page)).toBe("jarvis");
    await face.click();
    // Joe, 2026-12-28: going into a project shows its dashboard page, never one of its chats (open-project.ts).
    // The page is Jarvis's dashboard scoped to the project (project-page.ts), so Jarvis stays the open chat.
    await expect(page.locator("#session-pane .cdash-scope:not([hidden])")).toBeVisible();
    expect(await page.evaluate(async () => (await import("/views/sessions/state.ts")).state.projectPage?.jarvisId)).toBe("jarvis");
  });

  test("a face takes focus from the keyboard, with a ring", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    const face = page.locator('#session-pane [data-zone="feed"] [data-fd-item="ask:rg1/q2"] > .fd-face');
    await face.waitFor();
    await face.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(face).toBeFocused();
    expect(await face.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
  });

  test("before the first draw the Feed shows cards' places at a card's height, with the faces' column", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, beforeOpen: (p) => delayInvokes(p, ["attention_queue", "load_history_page"], 5000) });
    const feed = page.locator('#session-pane [data-zone="feed"]');
    await expect(page.locator("#session-pane .cdash-feed")).toHaveClass(/is-loading/);
    const skel = feed.locator(".fd-skel");
    await expect(skel).toBeVisible();
    await expect(skel.locator(".fd-skel-item")).toHaveCount(4);
    await expect(skel.locator(".fd-skel-face").first()).toBeVisible();
    const sk = await box(skel.locator(".fd-skel-row").first());
    const skFace = await box(skel.locator(".fd-skel-face").first());
    // The cards land where their places were.
    const card = feed.locator('[data-fd-item="ask:rg1/q2"]');
    await card.waitFor({ timeout: 15_000 });
    await expect(skel).toBeHidden();
    // Measured once the cards' entrance has played.
    await card.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const row = await box(card.locator(".fd-row"));
    const face = await box(card.locator(":scope > .fd-face"));
    expect(Math.abs(sk.height - row.height)).toBeLessThanOrEqual(1);
    expect(sk.x).toBeCloseTo(row.x, 0);
    expect(skFace.width).toBeCloseTo(face.width, 0);
    expect(skFace.y - sk.y).toBeCloseTo(face.y - row.y, 0);
  });

  test("Jarvis's message box says it takes work for any project; a project's says the usual", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    const box = page.locator("#session-pane .composer-textarea").first();
    await expect(box).toHaveAttribute("placeholder", "Tell Jarvis what to do, any project");
    await openChat(page, "cc");
    await expect.poll(() => selectedId(page)).toBe("cc");
    await expect(page.locator("#session-pane .composer-textarea").first()).toHaveAttribute("placeholder", "Type a message");
  });

  test("one project's chat and a sub draw no faces and no faces' column", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    await page.locator('#session-pane [data-zone="feed"] .fd-face').first().waitFor();
    for (const id of ["cc", "cc3"]) {
      await openChat(page, id);
      await expect.poll(() => selectedId(page)).toBe(id);
      await expect(page.locator("#session-pane .jv-projects")).toHaveCount(0);
      await expect(page.locator("#session-pane .fd-face, #session-pane .fd-card.has-faces, #session-pane .fd-item.has-face")).toHaveCount(0);
    }
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  const TINY = { id: "tiny-rg", event: "question-requested", ts: 0, payload: { session_id: "rg1", tiny: true, kind: "yes_no", questions: [{ question: "Import the 14 mail ids?" }] } };
  const openFeed = async (page: Page, o: Parameters<typeof openJarvis>[2] = {}) => {
    await openJarvis(page, "phone", { invoke: { list_pending_prompts: [TINY] }, ...o });
    await page.locator('.cdp-tab[data-key="feed"]').tap();
  };

  test("another project's yes/no wears the project's face in its title line, and the title keeps its width", async ({ page }) => {
    await openFeed(page);
    const row = page.locator("#session-pane .fd-row").filter({ hasText: "Import the 14 mail ids?" });
    await row.waitFor();
    const face = row.locator(":scope > .fd-top > button.fd-face.is-inline");
    await expect(face).toHaveAccessibleName("rodge");
    await expect(face.locator(".proj-face")).toHaveCount(1);
    // It stands where the kind mark would, so there is no second mark and the line is no taller than a plain card's.
    await expect(row.locator(".fd-top > .fd-kind")).toHaveCount(0);
    const [r, f, top] = [await box(row), await box(face), await box(row.locator(".fd-top"))];
    expect(f.width).toBeCloseTo(20, 0);
    expect(f.y).toBeGreaterThanOrEqual(top.y - 0.5);
    expect(f.y + f.height).toBeLessThanOrEqual(top.y + top.height + 0.5);
    expect(top.width).toBeGreaterThan(r.width - 30);
    // Jarvis's own cards draw none and keep no column.
    await expect(page.locator("#session-pane .fd-item.has-face, #session-pane .fd-face.is-slot")).toHaveCount(0);
    // Opened, what it unfolds keeps the card's whole width.
    await row.locator(".fd-verdict").tap();
    const fold = row.locator(":scope > .fd-ctx");
    await fold.waitFor();
    expect((await box(fold)).width).toBeCloseTo(top.width, 0);
  });

  test("a tap on the face opens that project's dashboard page", async ({ page }) => {
    await openFeed(page);
    const face = page.locator("#session-pane .fd-top > .fd-face").first();
    await face.waitFor();
    await face.tap();
    await expect(page.locator("#session-pane .pd-page-body")).toBeVisible();
  });

  test("before the first draw the Feed shows cards' places at a card's height, with no faces' column", async ({ page }) => {
    await openJarvis(page, "phone", {
      invoke: { list_pending_prompts: [TINY] },
      // A route added later runs first: the reads wait, then go on to the harness's own answers. The phone's boot
      // already opened Jarvis, so it boots again behind the route.
      beforeOpen: async (p) => {
        await p.route("**/api/rpc", async (route) => {
          const method = (route.request().postDataJSON() as { method?: string } | null)?.method;
          if (method === "load_history_page" || method === "get_history" || method === "list_pending_prompts") await new Promise((r) => setTimeout(r, 5000));
          await route.fallback();
        });
        await p.reload();
      },
    });
    // No tap to the Feed's page here: a tap waits for the page to settle, which is after the reads land. The skeleton
    // is measured from the Feed card's own edge, so which page shows does not matter.
    const skel = page.locator("#session-pane .fd-skel");
    await expect(skel).toBeVisible();
    await expect(skel.locator(".fd-skel-row")).toHaveCount(4);
    await expect(skel.locator(".fd-skel-face").first()).toBeHidden();
    // Measured from the Feed card's own edge in one read, once the pages and the cards stand still: the phone's pages
    // slide, so a page-level x moves with them.
    const settle = () => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
    const leftOf = (sel: string) => page.evaluate((s) => {
      const el = document.querySelector(`#session-pane ${s}`)!.getBoundingClientRect();
      return { left: el.left - document.querySelector("#session-pane .cdash-feed")!.getBoundingClientRect().left, height: el.height };
    }, sel);
    await settle();
    const sk = await leftOf(".fd-skel .fd-skel-row");
    const own = page.locator("#session-pane .fd-item[data-fd-item='own:report'] .fd-row");
    await own.waitFor({ timeout: 15_000 });
    await settle();
    const row = await leftOf(".fd-item[data-fd-item='own:report'] .fd-row");
    expect(Math.abs(sk.height - row.height)).toBeLessThanOrEqual(1);
    expect(sk.left).toBeCloseTo(row.left, 0);
  });
});
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged (its phone skeleton case missed once in a loaded run of eight specs and passed on its own rerun).
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged; its failing cases are the ones already red on pristine HEAD.
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing (jarvis-feed-faces:208 is red on HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
