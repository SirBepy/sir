// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/features-html.ts, src/views/sessions/chat-dashboard/features-card.css, src/views/sessions/chat-dashboard/features-waits.ts, src/views/sessions/chat-dashboard/plan-card.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Locator } from "@playwright/test";
import { openPlan, planFixture } from "./visual-review-scenes";

// The Plan card against the page Joe agreed (docs/design/plan-card-one-list.html): numbers read off the rendered card,
// so a look that drifts from it fails here and not only in a picture. Fixtures are the visual-review scene's.

/** Computed styles and boxes of the card, read in the page. */
const read = <T>(card: Locator, fn: (card: HTMLElement) => T): Promise<T> => card.evaluate(fn);

test.describe("Plan card look / desktop", () => {
  test("no header, nine lines high, no scrollbar, in every state", async ({ page }) => {
    for (const name of ["many", "running-only", "one-line", "empty", "calm"]) {
      const card = await openPlan(page, "desktop", planFixture(name));
      const m = await read(card, (c) => {
        const list = c.querySelector<HTMLElement>(".pf-list")!;
        const r = list.getBoundingClientRect();
        const first = list.firstElementChild!.getBoundingClientRect();
        return {
          height: r.height, top: r.top - c.getBoundingClientRect().top, firstTop: first.top - r.top,
          scrollbar: list.offsetWidth - list.clientWidth, sbWidth: getComputedStyle(list).scrollbarWidth,
          overflowY: getComputedStyle(list).overflowY, header: c.querySelectorAll(".pf-top, .pf-tabs, .pf-tab, .pf-qhd").length,
        };
      });
      expect(m.height, `${name}: 9 full lines (the last one ends at 320) + the 4px lead-in`).toBe(324);
      expect(m.top, `${name}: the list starts under the card's padding, no header band`).toBe(7);
      expect(m.scrollbar, `${name}: no scrollbar width`).toBe(0);
      expect(m.sbWidth).toBe("none");
      expect(m.overflowY).toBe("auto");
      expect(m.header).toBe(0);
      if (name !== "empty") expect(m.firstTop, `${name}: the first line sits 4px into the list`).toBe(4);
    }
  });

  test("a section line: 11px caps, weight 600, spaced, accent mix, sticky, hairline under the word", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("many"));
    const m = await read(card, (c) => {
      const probe = (css: string) => { const s = document.createElement("span"); s.style.color = css; c.appendChild(s); const v = getComputedStyle(s).color; s.remove(); return v; };
      const secs = [...c.querySelectorAll<HTMLElement>(".pf-sec")];
      const word = getComputedStyle(secs[0]!.querySelector(".pf-sec-w")!);
      const one = (s: HTMLElement) => {
        const cs = getComputedStyle(s), after = getComputedStyle(s, "::after"), before = getComputedStyle(s, "::before");
        return { position: cs.position, top: cs.top, height: s.getBoundingClientRect().height, marginTop: cs.marginTop, cursor: cs.cursor, select: cs.userSelect, afterWidth: after.borderTopWidth, afterOpacity: after.opacity, afterLeft: after.left, afterBottom: after.bottom, beforeHeight: before.height, beforeOpacity: before.opacity };
      };
      return {
        words: secs.map((s) => s.querySelector(".pf-sec-w")!.textContent),
        size: word.fontSize, weight: word.fontWeight, spacing: word.letterSpacing, transform: word.textTransform,
        color: word.color, mix: probe("color-mix(in srgb, var(--color-primary) 50%, var(--color-text-muted))"),
        first: one(secs[0]!), later: one(secs[1]!),
      };
    });
    expect(m.words).toEqual(["Running", "Queued", "Today", "Yesterday"]);
    expect([m.size, m.weight, m.transform]).toEqual(["11px", "600", "uppercase"]);
    expect(m.spacing).toBe("0.99px");
    expect(m.color).toBe(m.mix);
    for (const s of [m.first, m.later]) {
      expect([s.position, s.top, s.height, s.cursor, s.select]).toEqual(["sticky", "-4px", 32, "default", "none"]);
      expect([s.afterWidth, s.afterLeft, s.afterBottom, s.beforeHeight]).toEqual(["1px", "8px", "0px", "14px"]);
    }
    expect(m.first.marginTop, "no gap above the first line").toBe("0px");
    expect(m.later.marginTop).toBe("14px");
    expect(m.first.afterOpacity, "the first line has no divider until it sticks").toBe("0");
    expect(m.later.afterOpacity).toBe("1");
    expect(m.later.beforeOpacity, "no fade while nothing slides under it").toBe("0");
  });

  test("the lines sit where the agreed page puts them", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("many"));
    const tops = await read(card, (c) => {
      const list = c.querySelector<HTMLElement>(".pf-list")!;
      const t = list.getBoundingClientRect().top;
      return [...list.children].slice(0, 9).map((e) => Math.round(e.getBoundingClientRect().top - t));
    });
    // Running line, two jobs, a 14px gap, Queued line and its job, a 14px gap, Today and its first lines: 32px apiece.
    expect(tops).toEqual([4, 36, 68, 114, 146, 192, 224, 256, 288]);
  });

  test("scrolled: the line that sticks gets its hairline and a 14px fade; the bottom fade shows only while more is below", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("many"));
    const list = card.locator(".pf-list");
    await expect(list).toHaveClass(/is-over/);
    expect(await list.evaluate((e) => getComputedStyle(e).maskImage)).toContain("linear-gradient");
    await list.evaluate((e) => { e.scrollTop = 120; });
    const queued = card.locator(".pf-sec", { hasText: "Queued" });
    await expect(queued).toHaveClass(/is-stuck/);
    // The fade and the hairline ease in, so the settled value is polled.
    await expect.poll(() => queued.evaluate((e) => getComputedStyle(e, "::before").opacity)).toBe("1");
    await expect.poll(() => queued.evaluate((e) => getComputedStyle(e, "::after").opacity)).toBe("1");
    expect(await queued.evaluate((e) => e.getBoundingClientRect().top - e.parentElement!.getBoundingClientRect().top), "stuck at the list's top edge").toBe(0);
    await list.evaluate((e) => { e.scrollTop = e.scrollHeight; });
    await expect(list).not.toHaveClass(/is-over/);
    expect(await list.evaluate((e) => getComputedStyle(e).maskImage)).toBe("none");
    // Scrolling back up: the first line is not stuck any more and its divider is gone again.
    await list.evaluate((e) => { e.scrollTop = 0; });
    await expect(card.locator(".pf-sec").first()).not.toHaveClass(/is-stuck/);
  });

  test("Done titles sit back at .6 while something runs or waits and return to full strength when nothing does; icons stay full", async ({ page, context }) => {
    const busy = await openPlan(page, "desktop", planFixture("running-done"));
    const a = await read(busy, (c) => {
      const d = c.querySelector<HTMLElement>(".pf-feat.is-done")!;
      const live = c.querySelector<HTMLElement>(".pf-feat:not(.is-done) .pf-title")!;
      return { done: getComputedStyle(d.querySelector(".pf-title")!).opacity, live: getComputedStyle(live).opacity, icon: getComputedStyle(d.querySelector(".pf-ti")!).opacity, trail: getComputedStyle(d.querySelector(".pf-trail")!).opacity };
    });
    expect(a).toEqual({ done: "0.6", live: "1", icon: "1", trail: "1" });
    // A page of its own: a second mount on the same page keeps the first one's cards in the pane.
    const calm = await openPlan(await context.newPage(), "desktop", planFixture("calm"));
    const b = await read(calm, (c) => ({ done: getComputedStyle(c.querySelector(".pf-feat.is-done .pf-title")!).opacity, icon: getComputedStyle(c.querySelector(".pf-feat.is-done .pf-ti")!).opacity }));
    expect(b).toEqual({ done: "1", icon: "1" });
  });

  test("a queued line keeps the time column with an up-left arrow, and says what it waits for only while the arrow is pointed at", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("many"));
    const queued = card.locator(".pf-feat", { hasText: "Phone app fluidity" });
    const arrow = queued.locator(".pf-wait");
    await expect(arrow.locator("i")).toHaveClass(/ph-arrow-bend-left-up/);
    const rest = await read(card, (c) => {
      const q = [...c.querySelectorAll<HTMLElement>(".pf-feat")].find((f) => f.textContent?.includes("Phone app fluidity"))!;
      const muted = (() => { const s = document.createElement("span"); s.style.color = "var(--color-text-muted)"; c.appendChild(s); const v = getComputedStyle(s).color; s.remove(); return v; })();
      return {
        say: getComputedStyle(q.querySelector(".pf-say")!).opacity, trail: getComputedStyle(q.querySelector(".pf-trail")!).opacity,
        divider: getComputedStyle(q.querySelector(".pf-when")!, "::before").borderLeftWidth, arrow: getComputedStyle(q.querySelector(".pf-wait")!).color, muted,
        lit: c.querySelectorAll(".is-lit").length,
      };
    });
    expect(rest.say).toBe("0");
    expect(rest.trail).toBe("1");
    expect(rest.divider, "the divider stays").toBe("1px");
    expect(rest.arrow, "muted, never yellow").toBe(rest.muted);
    expect(rest.lit).toBe(0);
    // Pointing at the line's title says nothing.
    await queued.locator(".pf-title").hover();
    await expect(queued.locator(".pf-row")).not.toHaveClass(/is-asked/);
    await arrow.hover();
    await expect(queued.locator(".pf-row")).toHaveClass(/is-asked/);
    await expect(queued.locator(".pf-say")).toHaveText("after Feed contract build");
    await expect.poll(() => queued.locator(".pf-say").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    await expect.poll(() => queued.locator(".pf-trail").evaluate((e) => getComputedStyle(e).opacity)).toBe("0");
    const job = card.locator(".pf-feat", { hasText: "Feed contract build" }).first();
    await expect(job).toHaveClass(/is-lit/);
    // The followed job's title is brightened to the text colour and nothing else lights.
    const same = await read(card, (c) => {
      const t = (el: Element) => getComputedStyle(el.querySelector(".pf-title")!).color;
      const lit = c.querySelector(".pf-feat.is-lit")!;
      const plain = [...c.querySelectorAll(".pf-feat:not(.is-lit)")].find((f) => !f.classList.contains("is-done") && f.textContent?.includes("Plan card"))!;
      return { lit: t(lit), plain: t(plain), count: c.querySelectorAll(".is-lit").length };
    });
    expect(same.count).toBe(1);
    expect(same.lit).not.toBe(same.plain);
    await page.mouse.move(1270, 600);
    await expect(queued.locator(".pf-row")).not.toHaveClass(/is-asked/);
    await expect(card.locator(".is-lit")).toHaveCount(0);
  });

  test("pointing at a line brightens its text and leaves the icon tints and the background alone", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("many"));
    const row = card.locator(".pf-feat .pf-row").first();
    const snap = () => row.evaluate((r) => ({
      title: getComputedStyle(r.querySelector(".pf-title")!).color, icons: [...r.querySelectorAll(".pf-ti")].map((i) => getComputedStyle(i).color).join("|"), bg: getComputedStyle(r).backgroundColor,
    }));
    const before = await snap();
    await row.hover({ position: { x: 40, y: 16 } });
    await expect.poll(async () => (await snap()).title).not.toBe(before.title);
    const after = await snap();
    expect(after.icons, "icon tints kept").toBe(before.icons);
    expect(after.bg, "no hover background").toBe(before.bg);
  });

  test("a section line's count sentence comes after a 250 ms pause, numbers in the accent mix at weight 500", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("many"));
    const sec = card.locator(".pf-sec").first();
    const n = sec.locator(".pf-sec-n");
    expect(await n.evaluate((e) => getComputedStyle(e).opacity)).toBe("0");
    await sec.hover();
    expect(await n.evaluate((e) => getComputedStyle(e).opacity), "not at once").toBe("0");
    await expect.poll(() => n.evaluate((e) => getComputedStyle(e).opacity), { timeout: 3000 }).toBe("1");
    await expect(n).toHaveText("8 chats in 2 jobs");
    const b = await n.locator("b").first().evaluate((e) => {
      const probe = document.createElement("span"); probe.style.color = "color-mix(in srgb, var(--color-primary) 50%, var(--color-text-muted))"; document.body.appendChild(probe);
      const mix = getComputedStyle(probe).color; probe.remove();
      return { weight: getComputedStyle(e).fontWeight, color: getComputedStyle(e).color, mix };
    });
    expect(b.weight).toBe("500");
    expect(b.color).toBe(b.mix);
    // The sentence sits at the far right of the line.
    const gap = await sec.evaluate((s) => s.getBoundingClientRect().right - s.querySelector(".pf-sec-n")!.getBoundingClientRect().right);
    expect(gap).toBeLessThanOrEqual(10);
  });
});

test.describe("Plan card look / phone, real touch", () => {
  test.use({ hasTouch: true });
  test("a tap on a section line shows its count, a tap on the arrow shows what the line waits for, a tap elsewhere puts it away", async ({ page }) => {
    const card = await openPlan(page, "phone", planFixture("many"));
    const sec = card.locator(".pf-sec").first();
    const n = sec.locator(".pf-sec-n");
    expect(await n.evaluate((e) => getComputedStyle(e).opacity)).toBe("0");
    await sec.tap();
    await expect(sec).toHaveClass(/is-tap/);
    await expect.poll(() => n.evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    const queued = card.locator(".pf-feat", { hasText: "Phone app fluidity" });
    await queued.locator(".pf-wait").tap();
    await expect(queued.locator(".pf-row")).toHaveClass(/is-asked/);
    await expect.poll(() => queued.locator(".pf-say").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    await expect(card.locator(".pf-feat.is-lit")).toHaveCount(1);
    // A tap anywhere else puts the arrow's words away; a second tap on the arrow does too.
    await card.locator(".pf-feat").first().locator(".pf-title").tap();
    await expect(queued.locator(".pf-row")).not.toHaveClass(/is-asked/);
  });

  test("the list is nine lines high on a phone too, and nothing scrolls sideways", async ({ page }) => {
    for (const name of ["many", "empty"]) {
      const card = await openPlan(page, "phone", planFixture(name));
      const m = await read(card, (c) => { const l = c.querySelector<HTMLElement>(".pf-list")!; return { h: l.getBoundingClientRect().height, sb: l.offsetWidth - l.clientWidth, x: l.scrollWidth - l.clientWidth }; });
      expect(m).toEqual({ h: 324, sb: 0, x: 0 });
    }
  });
});
// Re-run green after the Plan line state change (a stopped sub with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.

// Reviewed 2026-12-27 (Jarvis home R8: a pending Plan card draws five shimmer lines at the list's height instead of nothing): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
