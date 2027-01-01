// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (one account tag on a group main chat, no GROUP word pill): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (a chat waiting to become a main chat reads as one at once): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (desktop: the header model and effort chip became a statusline chip next to the account chip): the model word is read from the chip now.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the open header's type icon follows a rename, and Change character no longer redraws the chat list): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-01 (project groups, step 6: a group main chat's header gained an account chip, the Drafts list a repo chip): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): the model and effort reads take desktop's text chip and, at phone width, the phone's own spans (hidden on desktop) by viewport; passes at both sizes. The phone model span is still hidden by session-header.css (reported as a product follow-up).
// Reviewed 2026-11-24: a chat open surfaces a parked question after the transcript mounts on the desktop and before it on the phone; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-13: sessions-wiring now wires the rate-limit banner to changeAccountForSession (setOnSwitchAccount) instead of setOnMoved; nothing this spec drives changed.
// Reviewed 2026-11-12 (honest sub states): subs gained queued/paused/usage-limit/stopped kinds with a dim ring and glyph, an avatar hover card, the Plan foot's sub counts and a glowing main-chat ring; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (project main chat): the sessions mount re-reads each project's main-chat pointer and repaints the open draft's slot; this spec has no pointer, so nothing it asserts changed, and it passes.
// Reviewed 2026-11-12: the /pickup button now starts its new chat only when the old one closed; nothing this spec asserts changed (not run here).
// Reviewed 2026-11-12 (the /close quick-reply chip and the close-failed state are removed from the sessions list, hover card and chat chrome): nothing this spec asserts changed. It passes.
// Reviewed 2026-11-11 (phone keyboard): pending-pane.ts no longer focuses the composer on open at phone width; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-10 (dash lane 3, code-check fixes): comment rewording, a transport case split and a deleted unused getter; nothing this spec asserts changed.
// Reviewed 2026-11-10 (dash lane 3): the Subchats card, Pin to sidemenu (replacing Move to sidebar in the chat menu) and the effort battery colours change nothing this spec asserts; it passes.
// Reviewed 2026-11-10: the question card pads the scroller cardPaddedScroller picks (this pane's transcript as before, or the chat dashboard's body while it shows), active-session.ts detaches the chat dashboard on dismount, and a read-only session keeps Messages; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-05: sub-list.ts's row button now opens a new window instead of moving the sub; a promoted draft's header and count are unchanged and this spec passes.
// Reviewed 2026-11-05: subchat-view.ts lost the header "Move to sidebar" button (it is a chat-menu item now); a promoted draft's header and count are unchanged and this spec passes.
// Reviewed 2026-11-05: a main chat waiting for its subs to close stays in Main chats with an hourglass, the sub list orders Finished by finish time, a sub header wears its list initials and the all-finished card names unmerged subs; this spec asserts none of those and it passes.
// Reviewed 2026-11-05: sub-list.ts and subchat-view.ts: the row names the tier, a mirrored chat has no Move buttons, and the header line carries the tier; a promoted draft's header and count are unchanged and this spec passes.
// Reviewed 2026-12-23 (Todos tile in the phone chat sheet carries the open todo count): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/sessions/pending-pane.ts, src/views/sessions/session-header.ts, src/views/sessions/subchat-view.ts, src/views/sessions/sub-list.ts, src/views/sessions/sessions-wiring.ts, src/views/sessions/session-statusbar.ts, src/views/sessions/active-session.ts
import { test, expect, type Page } from "@playwright/test";
import { fireEvent, mountView, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// First real end-to-end run: a chat started from a draft never got the subchat
// header dressing. Its header was built as a draft's and promoted in place, so the
// sub count icon never appeared once the chat had a sub, the model label kept the
// draft's pick ("Sonnet") while the registry said Opus, and the count that did show
// after re-selecting the chat went stale ("1" with four subs). Drives a real draft
// through its first send, at desktop and phone width.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 393, height: 852 };

const REAL = "real-main";
const CWD = "C:/Projects/alpha";
type Over = Parameters<typeof sessionInstance>[0];

/** The chat the daemon started, on Opus high (the registry's pick for a mode-on
 *  chat), and `n` hidden subs behind it. */
function rowsWith(n: number): unknown[] {
  const main = sessionInstance({ session_id: REAL, name: "CV redesign", cwd: CWD, pid: 200, model: "opus", effort: "high", busy: false, awaiting: "done" });
  const subs = Array.from({ length: n }, (_, i) =>
    sessionInstance({
      session_id: `sub-${i + 1}`, name: `Sub ${i + 1}`, cwd: CWD, pid: 300 + i, subchat_of: REAL, busy: true, awaiting: null,
      model: "sonnet", effort: "high",
    } as Over));
  return [main, ...subs];
}

// The model word the header carries: desktop's text chip, or the phone's own model span. The phone span is read as text only:
// session-header.css still hides it at phone width (its rank battery is gone), so it is not visible there.
const modelWord = (page: Page) => page.locator(
  (page.viewportSize()?.width ?? 0) > 768 ? "#session-pane .session-statusbar .sb-model-effort" : "#session-pane .session-header .meta-cfg-model-text",
);

async function startFromDraft(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [],
      get_active_sessions: [],
      list_subchats_on: [REAL],
      start_session: REAL,
      set_auto_accept: null,
      set_composer_draft: { updated_at: "2026-11-05T00:00:00.000Z" },
      clear_composer_draft: { updated_at: "2026-11-05T00:00:00.000Z" },
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      context_status: null,
      list_slash_commands: [],
      send_message: null,
      list_auto_accept: [],
    },
  });
  // A stand-in daemon: the listings answer from a mutable list, and starting the
  // session is what makes the real chat exist, so the promotion finds its row.
  await page.evaluate(({ real, rows }) => {
    const w = window as unknown as {
      __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } };
      __rows: unknown[];
      __ccInvokeCalls: Array<{ cmd: string; args?: unknown }>;
    };
    w.__rows = [];
    const orig = w.__TAURI__.core.invoke;
    w.__TAURI__.core.invoke = (cmd, args) => {
      if (cmd === "list_instances" || cmd === "get_active_sessions") return Promise.resolve(w.__rows);
      if (cmd === "start_session") {
        w.__ccInvokeCalls.push({ cmd, args });
        w.__rows = rows;
        return Promise.resolve(real);
      }
      return orig(cmd, args);
    };
  }, { real: REAL, rows: rowsWith(0) });
  await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
  await page.evaluate(() => {
    (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: { model: string; effort: string; accountId: string }) => void })
      .__launchDraftForTest({ path: "C:/Projects/alpha", name: "alpha" }, { model: "sonnet", effort: "high", accountId: "acc1" });
  });
  const box = page.locator("#session-pane .session-composer .composer-textarea");
  await box.waitFor();
  // The draft shows the pick it was made with.
  await expect(modelWord(page)).toHaveText(/Sonnet/);
  await box.fill("build the CV site");
  await page.locator("#session-pane .session-composer .composer-send").click();
  await page.waitForFunction(() => (window as unknown as { __ccInvokeCalls: Array<{ cmd: string }> }).__ccInvokeCalls.some((c) => c.cmd === "start_session"));
  await expect(page.locator("#session-pane .session-header .title")).toHaveText("alpha");
}

async function setRows(page: Page, rows: unknown[]): Promise<void> {
  await page.evaluate((r) => { (window as unknown as { __rows: unknown[] }).__rows = r; }, rows);
  await fireEvent(page, "instances-changed", [null]);
}

const header = (page: Page) => page.locator("#session-pane .session-header");
const countBtn = (page: Page) => header(page).locator(".sub-count-btn");

for (const [label, size] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test.describe(`view-harness / a chat started from a draft is a full subchats chat (${label})`, () => {
    test("its header is dressed on promotion, so the count icon shows once it has a sub", async ({ page }) => {
      await startFromDraft(page, size);
      // Dressed: the marker the live sync compares, empty for a chat that is not a sub.
      await expect(header(page)).toHaveAttribute("data-sub-of", "");
      await expect(countBtn(page)).toHaveCount(0);
      await setRows(page, rowsWith(1));
      await expect(countBtn(page)).toHaveText("1");
    });

    test("the count follows the same updates as the sidebar row, from one sub to four", async ({ page }) => {
      await startFromDraft(page, size);
      await setRows(page, rowsWith(1));
      await expect(countBtn(page)).toHaveText("1");
      await setRows(page, rowsWith(4));
      await expect(countBtn(page)).toHaveText("4");
      await expect(countBtn(page)).toHaveAttribute("title", "4 subchats");
      await setRows(page, rowsWith(2));
      await expect(countBtn(page)).toHaveText("2");
    });

    test("the model label follows the registry instead of keeping the draft's pick", async ({ page }) => {
      await startFromDraft(page, size);
      // The registry says Opus high for the started chat.
      await setRows(page, rowsWith(0));
      await expect(modelWord(page)).toHaveText(/Opus/);
      await expect(modelWord(page)).not.toHaveText(/Sonnet/);
    });

    test("turning the mode on later moves the label with the registry, with no reselect", async ({ page }) => {
      await startFromDraft(page, size);
      await setRows(page, rowsWith(0));
      await expect(modelWord(page)).toHaveText(/Opus/);
      // Another pick lands in the registry (a menu flip, the phone): the label follows.
      const rows = rowsWith(0) as Array<{ model: string; effort: string }>;
      rows[0]!.model = "sonnet";
      rows[0]!.effort = "medium";
      await setRows(page, rows);
      await expect(modelWord(page)).toHaveText(/Sonnet/);
      await expect((page.viewportSize()?.width ?? 0) > 768 ? modelWord(page) : header(page).locator(".meta-cfg-effort")).toContainText("medium");
    });
  });
}
// Checked against the reconnecting-marker slot added to the chat view (2026-12-16): contract unchanged.
// Reviewed 2026-12-18 (the header's project face fills its own icon after a repaint): what this spec asserts is unchanged.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-26 (pc-1986: mountStatusbar moved, unchanged, into active-session-statusbar.ts; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27: still holds with a chat open drawing only its newest 200 cached events (chat-open-window.ts).
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-30 (long main-thread blocks are named: the chats window wraps event handlers and the instances-changed sync steps in perf phases): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
