// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-26 (Jarvis home R2: sessions.ts marks the pane ready once its first load is done, for selectInChats): what this spec asserts is unchanged; run after it, its failing cases fail the same on the untouched HEAD sources.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-17 (the split hides the chat's floating parts while a panel covers it and a Preview with no pictures is not selectable): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-01 (Chats clears its root before each mount so no listener outlives a mount): nothing this spec asserts changed; it passes with the change.
// Reviewed 2026-11-23: Endpoint accounts and the Models & providers page do not change what this spec asserts.
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-14 (pc-1740, the sidebar project filter rail and the phone Filter by project submenu are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-10 (question-card-ask): the Ask panel and its strip/dial entries are gone, a question card's Ask (shown only in Dashboard view) minimizes the card and opens a thread in the Answers card, and the thread classes moved from ask-* to ax-*; nothing this spec asserts changed, and it passes.
// asserts: src/router.ts, src/views/sessions/sessions.ts, src/views/sessions/sessions-teardown.ts, src/views/sessions/split-panels/split.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// The Schedule view keeps one mounted instance in module state (its mount
// counter and the scheduled-items listener), so two chat splits that both
// answer the Schedule panel would fight over it. That needs the router to tear the old
// Chats view (and its split) down before the next one renders, and never to
// run two renders at once, because a view only hands back its teardown after
// its async render settles.

/** The real Chats view with a chat open, and a counter of Schedule mounts:
 *  every mount reads the schedule list exactly once. */
async function mountChats(page: Page): Promise<void> {
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [sessionInstance({ busy: false, awaiting: null })],
      get_active_sessions: [sessionInstance({ busy: false, awaiting: null })],
      poll_now: null,
      schedule_list: [],
      schedule_list_external: [],
    },
  });
  await openChat(page, "s1");
  await page.locator(".sp-strip").first().waitFor();

  await page.evaluate(() => {
    document.body.classList.add("chats-window-mode");
    const w = window as any;
    w.__dashMounts = 0;
    const tauri = w.__TAURI__;
    const passthrough = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) => {
      if (cmd === "schedule_list") w.__dashMounts++;
      return passthrough(cmd, args);
    };
  });
}

async function openSchedulePanelAndCountMounts(page: Page): Promise<number> {
  // Chats reads the schedule list for its own cards, so only the reads the panel adds count.
  const before = await page.evaluate(() => (window as any).__dashMounts as number);
  await page.evaluate(async () => (await import("/shared/global-panel.ts")).setGlobalPanel("schedule"));
  await expect(page.locator(".sp-panel .view-schedule")).toHaveCount(1);
  // A split left behind by an earlier mount would mount its own copy a beat later.
  await page.waitForTimeout(600);
  return (await page.evaluate(() => (window as any).__dashMounts as number)) - before;
}

test("leaving Chats and coming back leaves one split, so the Schedule panel mounts once", async ({ page }) => {
  await mountChats(page);
  await page.evaluate(async () => {
    const nav = (window as any).navigateTo as (n: string) => Promise<void>;
    await nav("sessions");
    await nav("sessions");
  });
  expect(await openSchedulePanelAndCountMounts(page)).toBe(1);
});

test("two navigations to Chats issued together leave one split, so the Schedule panel mounts once", async ({ page }) => {
  await mountChats(page);
  // A double click on Chats, or a tray route landing as the view mounts.
  await page.evaluate(async () => {
    const nav = (window as any).navigateTo as (n: string) => Promise<void>;
    await Promise.all([nav("sessions"), nav("sessions")]);
  });
  expect(await openSchedulePanelAndCountMounts(page)).toBe(1);
});

// A render that waits on an IPC call that never answers (a phone resuming over a
// half-open connection) must not hold every later navigation behind it.
test("a view whose render never settles stops blocking the navigation queued behind it after the timeout", async ({ page }) => {
  await mountView(page, { view: "blank" });
  const outcome = await page.evaluate(async () => {
    const router = await import("/router.ts");
    router.setNavigationTimeoutMs(300);
    router.registerView("stalled-view", () => new Promise<void>(() => {}));
    router.registerView("fine-view", (root: HTMLElement) => {
      root.innerHTML = '<div id="fine-view-mounted">fine</div>';
    });
    const nav = (window as any).navigateTo as (n: string) => Promise<void>;
    void nav("stalled-view");
    const second = nav("fine-view").then(() => "settled");
    // Without the timeout the second navigation never settles, so cap the wait.
    return Promise.race([second, new Promise<string>((r) => setTimeout(() => r("hung"), 3000))]);
  });
  expect(outcome).toBe("settled");
  await expect(page.locator("#fine-view-mounted")).toHaveCount(1);
});

test("a render that settles after it timed out neither takes over the teardown slot nor sets the page hash", async ({ page }) => {
  await mountView(page, { view: "blank" });
  const result = await page.evaluate(async () => {
    const w = window as any;
    const router = await import("/router.ts");
    router.setNavigationTimeoutMs(300);
    w.__tore = [] as string[];
    let release: () => void = () => {};
    router.registerView("late-view", () => new Promise<() => void>((resolve) => {
      release = () => resolve(() => w.__tore.push("late"));
    }));
    router.registerView("current-view", (root: HTMLElement) => {
      root.innerHTML = '<div id="current-view-mounted">current</div>';
      return () => w.__tore.push("current");
    });
    router.registerView("next-view", (root: HTMLElement) => {
      root.innerHTML = '<div id="next-view-mounted">next</div>';
    });
    const nav = w.navigateTo as (n: string) => Promise<void>;
    void nav("late-view");
    // Capped so a missing timeout fails this case instead of hanging it.
    await Promise.race([nav("current-view"), new Promise((r) => setTimeout(r, 3000))]);
    release();
    await new Promise((r) => setTimeout(r, 50));
    const afterLate = [...w.__tore];
    const hash = location.hash;
    await nav("next-view");
    return { afterLate, afterNext: [...w.__tore], hash };
  });
  // The late render's own teardown runs at once (nothing owns it); the current
  // view's teardown is still waiting for the next navigation.
  expect(result.afterLate).toEqual(["late"]);
  expect(result.hash).toBe("#current-view");
  expect(result.afterNext).toEqual(["late", "current"]);
});

// Re-run green 2026-12-10 after the when-done and linked-page leftovers (pc-1954, pc-1955); contract unchanged.

// pc-1931: teardownState also detaches the chat dashboard now; this spec still passes.
// Checked after the visible app name became Sir: nothing here asserts the old name.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// pc-2007 round 2: reviewed and rerun after the router's render-failure and late-teardown fixes; this spec's contract holds.

// pc-2007 P6: re-checked against the bar-screen slide transition (router.ts, phone-nav.css); contract unchanged.
// Reviewed 2026-12-17 (pc-2007 round 7: the router gains the swipe's mount-ahead and paging hooks): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-28 (the phone's Settings moved from the bottom bar into the ⋮ sheet, the phone Settings index gained a back arrow to Jarvis, the recorder's bar place is off): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
