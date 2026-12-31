// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (one account tag on a group main chat, no GROUP word pill): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (a group's chat head has no corner badge): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-01 (project groups, step 6: a group main chat's header gained an account chip, the Drafts list a repo chip): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-16 (chat heads, pc-1769): the sidebar rows, group headers and red dots became chat heads; the Closing group is the closing ring, and the quiet hourglass mark is a line in the hover card.
// Reviewed 2026-11-14 (pc-1740, the sidebar project filter rail and the phone Filter by project submenu are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-12 (honest sub states): subs gained queued/paused/usage-limit/stopped kinds with a dim ring and glyph, an avatar hover card, the Plan foot's sub counts and a glowing main-chat ring; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (project main chat): the sidebar lists one Main chats row per project; this spec's rows have no project pointer, so every mode-on chat lists as before, and it passes.
// Reviewed 2026-11-12 (the /close quick-reply chip and the close-failed state are removed from the sessions list, hover card and chat chrome): nothing this spec asserts changed. It passes.
// Reviewed 2026-11-10 (dash lane 3, code-check fixes): comment rewording, a transport case split and a deleted unused getter; nothing this spec asserts changed.
// Reviewed 2026-11-10 (dash lane 3): the Subchats card, Pin to sidemenu (replacing Move to sidebar in the chat menu) and the effort battery colours change nothing this spec asserts; it passes.
// asserts: src/views/sessions/sub-list.ts, src/views/sessions/main-chat.ts, src/views/sessions/sidebar-row-visuals.ts, src/views/sessions/session-header.ts, src/views/sessions/subchat-view.ts
// Reviewed 2026-11-05: sub-list.ts's row button now opens a new window instead of moving the sub; the lists and initials this spec asserts are unchanged and it passes.
// Reviewed 2026-11-05: subchat-view.ts lost the header "Move to sidebar" button (it is a chat-menu item now); the header initials and lists this spec asserts are unchanged and it passes.
import { test, expect, type Page } from "@playwright/test";
import { assistantMsg, capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, userMsg, chatsLoaded, openChat as selectChat } from "./harness";

// A main chat that picked "Wait for them" carries a quiet hourglass on its header
// count, the sub list orders Finished by finish time and scrolls when long, and a sub
// read in place wears its list type icon.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 393, height: 852 };

const CWD = "C:/Projects/cv-site";
type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) =>
  sessionInstance({ session_id: id, name, pid, cwd: CWD, ...over });
const sub = (id: string, name: string, pid: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, ...over });
const finished = (id: string, name: string, pid: number, over: Over = {}) =>
  sub(id, name, pid, { subchat_finished: true, awaiting: "done", ...over });

// Inside the sub list's one-hour fold, so these finished subs are listed rather than folded under "+N earlier".
const RECENT = Date.now() - 5 * 60_000;
const finishCard = (subId: string, ts: number) => ({
  id: `finish-${subId}-1`, ts, parent_id: "main", kind: "finish", sub_id: subId, sub_name: subId, round: 1, verdict: "Done", text: "ok",
});

function invokeFor(sessions: unknown[], cards: unknown[] = []) {
  const events = [userMsg("hello"), assistantMsg("hi")];
  return {
    ...SESSIONS_BASE_INVOKE,
    list_instances: sessions,
    get_active_sessions: sessions,
    list_subchats_on: ["main"],
    list_subchat_cards: cards,
    get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
    load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
    context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
    list_slash_commands: [],
    list_auto_accept: [],
  };
}

async function mount(page: Page, size: { width: number; height: number }, sessions: unknown[], cards: unknown[] = []): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, { view: "sessions", invoke: invokeFor(sessions, cards) });
  await chatsLoaded(page);
  await page.waitForTimeout(250);
}

const countBtn = (page: Page) => page.locator("#session-pane .session-header .sub-count-btn");
const listRows = (page: Page) => page.locator(".sub-list-popover .sub-row");

async function openMain(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelector(".view-sessions")?.setAttribute("data-mobile-pane", "list"));
  await selectChat(page, "main");
  await expect(page.locator("#session-pane .session-header .title")).toHaveText("cv-site");
  await page.locator(".session-composer .cc-typing-input").waitFor({ state: "attached" });
}

for (const [label, size] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test.describe(`view-harness / second subchats run (${label})`, () => {
    test("the header count carries the hourglass and the list says how to change your mind", async ({ page }) => {
      await mount(page, size, [chat("main", "CV redesign", 101, { closing: true }), sub("sub-a", "Footer", 102, { busy: true })]);
      await openMain(page);
      await expect(countBtn(page).locator(".sub-close-wait")).toHaveCount(1);
      await expect(countBtn(page)).toHaveAttribute("title", /Closing when its subs finish/);
      await countBtn(page).click();
      await expect(page.locator(".sub-list-popover .sub-list-note")).toContainText("Close it again to change your mind");
      await capture(page, `main-chat-close-wait-list-${label}`);
    });

    test("a chat that is not waiting shows none of it", async ({ page }) => {
      await mount(page, size, [chat("main", "CV redesign", 101), sub("sub-a", "Footer", 102, { busy: true })]);
      await openMain(page);
      await expect(countBtn(page).locator(".sub-close-wait")).toHaveCount(0);
      await countBtn(page).click();
      await expect(page.locator(".sub-list-popover .sub-list-note")).toHaveCount(0);
    });

    test("Finished lists the sub that finished last first, by its finish card, whatever order the rows came in", async ({ page }) => {
      const subs = [finished("sub-a", "Alpha", 102), finished("sub-b", "Bravo", 103), finished("sub-c", "Charlie", 104)];
      const cards = [finishCard("sub-a", RECENT + 3000), finishCard("sub-b", RECENT + 9000), finishCard("sub-c", RECENT + 6000)];
      await mount(page, size, [chat("main", "CV redesign", 101), ...subs], cards);
      await openMain(page);
      await countBtn(page).click();
      await listRows(page).first().waitFor();
      const order = await listRows(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.subId));
      expect(order).toEqual(["sub-b", "sub-c", "sub-a"]);
      await capture(page, `sub-list-finished-order-${label}`);
    });

    test("a long list scrolls inside the popover and never runs off the screen", async ({ page }) => {
      const subs = Array.from({ length: 24 }, (_, i) => finished(`sub-${i}`, `Job ${i}`, 200 + i));
      const cards = subs.map((s, i) => finishCard(s.session_id, RECENT + i * 10));
      await mount(page, size, [chat("main", "CV redesign", 101), ...subs], cards);
      await openMain(page);
      await expect(countBtn(page)).toContainText("24");
      await countBtn(page).click();
      await expect(listRows(page)).toHaveCount(24);
      const pop = page.locator(".sub-list-popover");
      const box = (await pop.boundingBox())!;
      expect(box.y + box.height, "its bottom edge is on screen").toBeLessThanOrEqual(size.height);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      const scroll = await pop.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY }));
      expect(scroll.oy).toBe("auto");
      expect(scroll.sh, "there is more to scroll to than fits").toBeGreaterThan(scroll.ch);
      // The oldest finish is reachable by scrolling, and is last.
      await pop.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect(listRows(page).last()).toBeInViewport();
      expect(await listRows(page).last().getAttribute("data-sub-id")).toBe("sub-0");
      await capture(page, `sub-list-24-rows-${label}`);
    });

    test("a sub read in place wears the same chat type icon as its list row", async ({ page }) => {
      await mount(page, size, [chat("main", "CV redesign", 101), sub("sub-a", "Footer links", 102, { busy: true })]);
      await openMain(page);
      await countBtn(page).click();
      await expect(listRows(page).first().locator(".sub-dot .chat-kind-glyph")).toBeVisible();
      await listRows(page).first().click();
      await expect(page.locator("#session-pane .session-header .sub-back-btn")).toBeVisible();
      const avatar = page.locator("#session-pane .session-header .session-header-avatar .chat-kind-glyph");
      await expect(avatar).toHaveClass(/ph-briefcase/);
      await capture(page.locator("#session-pane .session-header"), `sub-header-kind-${label}`);
    });
  });
}

// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-18 (the header's project face fills its own icon after a repaint): what this spec asserts is unchanged.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-26 (Jarvis is the way into a chat): the closing-head and hover-card tests are removed with the chat heads; the header count and sub list tests are unchanged.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.

// Reviewed 2026-12-28 (a question card's chips show the project the asking chat works in, from its own folder, and drop a leading repo name from the chat's name): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
