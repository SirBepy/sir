import type { Locator, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, type InvokeMap, openChat } from "./harness";
// A circular import on purpose: the jarvis-home scene reuses openJarvis, read only inside its states.
import { JARVIS_HOME } from "./visual-review-scene-jarvis-home";

// Scenes for `pnpm run visual-review` (docs/architecture/visual-review.md). A scene says how to mount one
// surface through the view harness and which named states it can be driven into; the spec
// (visual-review.view.spec.ts) turns every viewport x state into one test that writes labelled PNGs and a manifest.
// To cover a new surface, add a scene here: reuse mountView / mountViewPhone, never a second browser stack.

/** `narrow` is the desktop app in a small window (mouse, no touch, under the 768 px breakpoint): the size Joe's
 *  screenshots showed, where phone-sized controls once landed on a mouse. Only the `narrow` scene lists it, and the
 *  spec adds it only when asked for with `--viewports narrow`. */
export type Viewport = "phone" | "desktop" | "narrow";

export const VIEWPORTS: Record<Viewport, { width: number; height: number }> = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 860 },
  narrow: { width: 640, height: 720 },
};

/** What a state hands back to be photographed besides the whole page. */
export interface StateResult {
  /** One element worth a close crop (the card that was swiped, the row that was hovered). */
  crop?: Locator;
  /** Runs after the pictures, e.g. lifts the finger that a mid-swipe state is still holding down. */
  release?: () => Promise<void>;
  /** More pictures of the same state, taken in order after the first: `snap(suffix, what)` photographs the page now.
   *  For a state that is about how the page changes over time (a project switch), not one frame. */
  frames?: (snap: (suffix: string, what: string) => Promise<void>) => Promise<void>;
}

export interface SceneState {
  description: string;
  viewports: Viewport[];
  /** Mounts what the state needs, then drives it. Always starts on a fresh page. */
  run(page: Page, viewport: Viewport): Promise<StateResult | void>;
  /** Photograph at once, without the short wait that lets a started transition finish (the first frames of a switch). */
  immediate?: boolean;
}

export interface Scene {
  name: string;
  description: string;
  states: Record<string, SceneState>;
}

// ---- real touch ------------------------------------------------------------------------------------------------

type Cdp = Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>>;

/** A finger that stays down: touchStart at `fromX`, moves to `toX`, and is lifted only by `lift()`. Real touch
 *  events through CDP (Input.dispatchTouchEvent), the pointer events a swipe reads; scrollLeft or a synthetic
 *  fireEvent would not exercise the gesture code. */
export async function holdFinger(page: Page, fromX: number, toX: number, y: number, steps = 10, pause = 16): Promise<() => Promise<void>> {
  const cdp: Cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fromX, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(fromX + ((toX - fromX) * i) / steps), y }] });
    await page.waitForTimeout(pause);
  }
  return async () => { await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); };
}

// ---- the Feed scene --------------------------------------------------------------------------------------------

const SEND = "mcp__cc_conductor__send_message";
const NOW = Date.now();
let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, at: number, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

const HISTORY = [
  user("is the board id stored per project?", NOW - 900_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, NOW - 880_000),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 600_000),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, NOW - 300_000),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on the hook", text: "A hook blocks every flutter command." }, NOW - 60_000),
];

const SESSION = sessionInstance();
const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

const FEED_INVOKE: InvokeMap = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
};

/** The marks a chat stored before the topic cards: only the old `read` map, none of `dismissed`, `seen`, `pinned`,
 *  `muted`, `ticked` or `gone`. Shows what a Feed does with a chat whose stored data predates its fields. */
const LEGACY_MARKS = {
  read: Object.fromEntries(["t1", "t2", "t3", "t4"].map((k, i) => [k, NOW - 800_000 + i * 1000])),
  threads: {},
  questions: [],
  recaps: [],
};

interface OpenOpts {
  /** The stored marks predate the topic cards: only the legacy `read` map. */
  legacy?: boolean;
  /** What the chat said; the default is the four-card fixture. */
  history?: unknown[];
  /** Topics Joe already cleared (the daemon's `dismissed` map) and the legacy cards it holds under `recaps`. */
  dismissed?: Record<string, number>;
  recaps?: unknown[];
  /** What the phone's static rpc mock answers a Feed save with (a swipe's dismiss or pin). */
  feedMark?: unknown;
  /** False for a Feed that has no card to wait for (an empty one). */
  rows?: boolean;
}

const pageOf = (history: unknown[]) => ({ events: history, oldest_seq: 0, newest_seq: history.length, has_more: false });

async function openFeedDesktop(page: Page, o: OpenOpts): Promise<void> {
  await page.setViewportSize(VIEWPORTS.desktop);
  const invoke: InvokeMap = { ...FEED_INVOKE, ...(o.history ? { load_history_page: pageOf(o.history) } : {}), ...(o.legacy ? { answers_state: LEGACY_MARKS } : {}) };
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
  if (!o.legacy) await installFeedMarks(page, { dismissed: o.dismissed ?? {}, recaps: o.recaps });
  await openChat(page, SESSION.session_id);
  // The dashboard may draw no Feed zone at all when nothing is in it, so wait for the dashboard, not the Feed.
  if (o.rows === false) { await page.locator("#session-pane .cdash").waitFor(); await page.waitForTimeout(600); return; }
  await page.locator("#session-pane .cdash .cdash-feed .fd-row[data-fd-key]").first().waitFor();
}

const PHONE_MAIN = { list_instances: [MAIN], get_active_sessions: [MAIN], list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null };
const phoneMarks = (o: OpenOpts) => (o.legacy
  ? LEGACY_MARKS
  : { read: {}, threads: {}, questions: [], dismissed: o.dismissed ?? {}, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: {}, recaps: o.recaps ?? [] });

async function openFeedPhone(page: Page, o: OpenOpts): Promise<void> {
  await page.setViewportSize(VIEWPORTS.phone);
  // A main chat: the phone draws it as two swipe pages, the Feed on the first of them.
  await mountViewPhone(page, {
    view: "sessions",
    invoke: { ...FEED_INVOKE, ...PHONE_MAIN, ...(o.history ? { load_history_page: pageOf(o.history) } : {}), answers_state: phoneMarks(o),
      // The phone's rpc mock is static: this is what saving a swipe's dismiss or pin answers, so a committed swipe saves instead of "Could not save".
      feed_mark: o.feedMark ?? { dismissed: {}, restored: {} },
      feed_context: { started_by: null, earlier: [], has_more: false } },
  });
  await openChat(page, "main");
  if (o.rows === false) { await page.locator("#session-pane .session-composer").waitFor(); await page.waitForTimeout(600); return; }
  await page.locator("#session-pane .cdash-left .fd-row[data-fd-key]").first().waitFor();
}

const open = (page: Page, viewport: Viewport, o: OpenOpts | boolean = {}) => {
  const opts = typeof o === "boolean" ? { legacy: o } : o;
  return viewport === "phone" ? openFeedPhone(page, opts) : openFeedDesktop(page, opts);
};
const phoneCard = (page: Page, text: string) => page.locator("#session-pane .cdash-left .fd-row", { has: page.locator(".fd-verdict", { hasText: text }) });
const deskCard = (page: Page, text: string) => page.locator("#session-pane .cdash .cdash-feed .fd-row", { has: page.locator(".fd-verdict", { hasText: text }) });
const feedOf = (page: Page, viewport: Viewport) => page.locator(viewport === "phone" ? "#session-pane .cdash-left .cdash-feed" : "#session-pane .cdash .cdash-feed");

/** Drags a finger on the "Trello is in" card from `from` (a share of its width) by `share` of its width (negative =
 *  left), real touch events. Held down for the picture, or lifted first and left to settle. */
function swipeState(share: number, released: boolean, description: string): SceneState {
  return {
    description,
    viewports: ["phone"],
    async run(page, viewport) {
      await open(page, viewport, { feedMark: share < 0 ? { dismissed: { t3: NOW }, restored: {} } : { pinned: { t3: NOW }, dismissed: {}, restored: {} } });
      const row = phoneCard(page, "Trello is in");
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      const y = Math.round(box.y + box.height / 2);
      const from = Math.round(box.x + box.width * (share < 0 ? 0.92 : 0.08));
      const lift = await holdFinger(page, from, from + Math.round(box.width * share), y, 12, 30);
      const item = row.locator("xpath=..");
      if (!released) return { crop: item, release: lift };
      await lift();
      await page.waitForTimeout(500);
      // Past the threshold the swipe's action is done (a dismissed card is gone), so there is no card left to crop.
      return (await item.count()) === 0 ? {} : { crop: item };
    },
  };
}

const sideName = (share: number) => (share < 0 ? "left" : "right");
function swipeAt(share: number, released: boolean): [string, SceneState] {
  const pct = Math.round(Math.abs(share) * 100);
  const dir = sideName(share);
  const name = released ? `swipe-${dir}-released-${pct}` : `swipe-${dir}-${pct}`;
  const what = released
    ? `Finger lifted after dragging a card ${pct}% of its width to the ${dir} (the card commits when it would rest past 55% of its width)`
    : `Finger still down, a card dragged ${pct}% of its width to the ${dir}`;
  return [name, swipeState(share, released, `${what} (real touch events)`)];
}

// ---- History and project switch fixtures -----------------------------------------------------------------------

/** Twenty-five cleared topics, as legacy cards the daemon holds under `recaps`, each already dismissed. */
const LEGACY_CARDS = Array.from({ length: 25 }, (_, i) => ({
  key: `lg-${i}`, at: NOW - (i + 1) * 3_600_000, title: `Cleared topic ${i + 1}`, line: `What topic ${i + 1} said.`, urgent: false, settled: false, covers: [], sources: [],
}));
const LEGACY_DISMISSED = Object.fromEntries(LEGACY_CARDS.map((c) => [c.key, NOW - 1000]));
const HIST_OPTS: OpenOpts = { history: [], dismissed: LEGACY_DISMISSED, recaps: LEGACY_CARDS, rows: false };

/** The nearest scrolling ancestor of the Feed, scrolled to its end the way a thumb or a wheel does. */
const scrollToEnd = (page: Page, viewport: Viewport) => feedOf(page, viewport).evaluate((el) => {
  for (let p: HTMLElement | null = el.parentElement; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) { p.scrollTop = p.scrollHeight; return; }
  }
  window.scrollTo(0, document.body.scrollHeight);
});

async function openHistory(page: Page, viewport: Viewport): Promise<void> {
  await open(page, viewport, HIST_OPTS);
  const tab = feedOf(page, viewport).locator('.fd-tab[data-tab="history"]');
  await (viewport === "phone" ? tab.tap() : tab.click());
  await feedOf(page, viewport).locator(".fd-hl").first().waitFor();
}

/** History as `stage` 0 (first ten lines), 1 (after one scroll to the end: twenty) or 2 (the end: all 25). */
function historyState(stage: 0 | 1 | 2, description: string): SceneState {
  return {
    description,
    viewports: ["phone", "desktop"],
    async run(page, viewport) {
      await openHistory(page, viewport);
      const lines = feedOf(page, viewport).locator(".fd-hl");
      const want: number[] = [10, 20, 25];
      for (let s = 1; s <= stage; s++) {
        await scrollToEnd(page, viewport);
        // A tall screen shows the quiet "Show 10 more" button instead of an end to scroll to; tap it then.
        await page.waitForTimeout(500);
        if ((await lines.count()) < want[s]!) {
          await feedOf(page, viewport).locator('.fd-item:not(.is-leaving) [data-act="hl-more"]').click();
        }
        await page.waitForFunction(([sel, n]) => document.querySelectorAll(sel as string).length >= (n as number), ["#session-pane .fd-hl", want[s]!]);
        await page.waitForTimeout(450);
      }
      await scrollToEnd(page, viewport);
      await page.waitForTimeout(200);
    },
  };
}

const CLEARED_HISTORY = (() => {
  let k = 0;
  const t = (tool_name: string, input: Record<string, unknown>, at: number) => tool(tool_name, input, at, `sw${++k}`);
  return [
    user("is the board id stored per project?", NOW - 600_000),
    ...t(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own **board id**." }, NOW - 590_000),
    ...t(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 380_000),
    ...t(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 60_000),
  ];
})();
/** The first two topics are cleared; the keys are the tool-use ids the topics are keyed by (sw1 is the answer). */
const CLEARED_MARKS = { sw1: NOW - 5_000, sw2: NOW - 4_000 };

/** A project switch with two cleared topics waiting in the chat that opens: Alpha is open, the daemon then takes
 *  2.2 s to answer for Beta, and the page is photographed at several instants from the click on. */
const SWITCH_FRAMES = [0, 250, 700, 1300, 1900];
function switchState(): SceneState {
  return {
    description: `Switching to another chat with two cleared cards while the daemon is slow (2.2 s): the page right after the click, then at about ${SWITCH_FRAMES.slice(1).join(", ")} ms, then settled`,
    viewports: ["phone", "desktop"],
    immediate: true,
    async run(page, viewport) {
      const A = sessionInstance({ session_id: "s-alpha", name: "Alpha", pid: 101, cwd: "C:/Projects/alpha" });
      const B = sessionInstance({ session_id: "s-beta", name: "Beta", pid: 102, cwd: "C:/Projects/beta" });
      let slow = false;
      if (viewport === "desktop") {
        await page.setViewportSize(VIEWPORTS.desktop);
        await mountView(page, {
          view: "sessions", chatView: "dashboard",
          invoke: { ...FEED_INVOKE, list_instances: [A, B], get_active_sessions: [A, B], load_history_page: pageOf(CLEARED_HISTORY) },
        });
        await installFeedMarks(page, { dismissed: CLEARED_MARKS });
        await page.evaluate(() => {
          const w = window as unknown as { __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }; __slow: boolean };
          w.__slow = false;
          const orig = w.__TAURI__.core.invoke;
          w.__TAURI__.core.invoke = (cmd, args) => (cmd === "answers_state" && w.__slow ? new Promise((res) => setTimeout(() => res(orig(cmd, args)), 2200)) : orig(cmd, args));
        });
        await openChat(page, "s-alpha");
        await page.locator("#session-pane .cdash .cdash-feed .fd-row").first().waitFor();
        await page.evaluate(() => { (window as unknown as { __slow: boolean }).__slow = true; });
        await openChat(page, "s-beta");
      } else {
        const MAIN_A = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
        const OTHER = sessionInstance({ session_id: "other", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
        await page.setViewportSize(VIEWPORTS.phone);
        await mountViewPhone(page, {
          view: "sessions",
          invoke: {
            ...FEED_INVOKE, ...PHONE_MAIN, list_instances: [MAIN_A, OTHER], get_active_sessions: [MAIN_A, OTHER], list_subchats_on: ["main", "other"],
            answers_state: { read: {}, threads: {}, questions: [], dismissed: CLEARED_MARKS, restored: {} },
            load_history_page: pageOf(CLEARED_HISTORY),
          },
        });
        await page.route("**/api/rpc", async (route) => {
          const body = route.request().postDataJSON() as { method: string };
          if (slow && body.method === "answers_state") await new Promise((res) => setTimeout(res, 2200));
          await route.fallback();
        });
        await openChat(page, "main");
        await page.locator("#session-pane .cdash-left .fd-row").first().waitFor();
        slow = true;
        await openChat(page, "other");
      }
      return {
        frames: async (snap) => {
          let last = 0;
          for (const [i, at] of SWITCH_FRAMES.entries()) {
            if (at > last) await page.waitForTimeout(at - last);
            last = at;
            await snap(`frame-${i + 1}`, `about ${at} ms after the click, the daemon still silent`);
          }
          await page.waitForTimeout(2600);
          await snap("settled", "after the daemon answered: only the one standing card");
        },
      };
    },
  };
}

// ---- Feed fixtures: very long title, empty --------------------------------------------------------------------

const LONG_WORD = "https://example.com/a/very/long/path/that/never/breaks/because/it/has/no/spaces/and/keeps/going/and/going/index.html?query=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const LONG_HISTORY = [
  user("what is blocking the release?", NOW - 900_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes", text: "Short one next to it." }, NOW - 500_000, "lg2"),
  ...tool(SEND, {
    kind: "blocker", tone: "bad",
    verdict: "Stuck on the macOS publish step because the notarization service rejected the signed build twice in a row and the retry window has closed",
    text: `The notarization log says the bundle has an unsigned helper binary. Full log: ${LONG_WORD}. Every retry hits the same wall, so nothing can ship until the helper is signed or dropped from the bundle.`,
    done: ["Windows build published", "Checked the entitlements file against the last working release, no difference found"],
  }, NOW - 60_000, "lg1"),
];

// ---- day Clear, Reply and Close, draft Ask again --------------------------------------------------------------------

const STATUS = "mcp__cc_conductor__report_turn_status";
const DAY = new Date(NOW);
const YESTERDAY = new Date(DAY.getFullYear(), DAY.getMonth(), DAY.getDate() - 1, 12).getTime();
const TODAY = NOW - 120_000;
/** Two cards yesterday, two today: a day header (with its quiet Clear) over each pair. */
const TWO_DAYS = [
  user("is the board id stored per project?", YESTERDAY - 60_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, YESTERDAY, "y1"),
  ...tool(SEND, { kind: "do_this", verdict: "Add the board name", text: "Type the board name in the settings modal." }, YESTERDAY + 60_000, "y2"),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, TODAY, "t1"),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on the hook", text: "A hook blocks every flutter command." }, TODAY + 30_000, "t2"),
  ...tool(STATUS, { status: "done" }, TODAY + 40_000, "t3"),
];

const DRAFT_TOOL = "mcp__cc_conductor__write_draft";
const LENAR = {
  id: "d1", topic: "Fix shipped", brief: "", receipts: [], state: "needs-you", origin_session_id: SESSION.session_id, origin_label: "",
  created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
  variants: [{
    recipient: "Lenar Rakhmatulin", handle_n: 1, current: 2, person: null, platform: "Shortcut", sent: false,
    versions: [
      { n: 1, body: "Fixed in v0.2.150. Moving this to Ready for QA.", author: "ai", note: "First wording", created_at: "" },
      { n: 2, body: "Fixed in **v0.2.150**, out Thursday the 14th.\n\nThe hover card now waits for the board to confirm the card id, so it stops flickering. Moving this to Ready for QA.", author: "ai", note: "Shorter, with the date", created_at: "" },
    ],
  }],
};
const DRAFT_HISTORY = [
  user("comment on sc-1234 for lenar saying it's fixed", NOW - 300_000),
  { type: "tool_use", tool_name: DRAFT_TOOL, input: { action: "add", topic: "Fix shipped", recipient: "Lenar Rakhmatulin", body: "Fixed" }, id: "w1", timestamp: NOW - 290_000, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: "w1", output: { type: "text", text: JSON.stringify({ ok: true, draft: LENAR }) }, is_error: false, timestamp: NOW - 290_000 },
];

/** The draft card opened (and its note box when `ask`), on the viewport's own Feed. */
function draftAskState(ask: boolean, description: string): SceneState {
  return {
    description,
    viewports: ["phone", "desktop"],
    async run(page, viewport) {
      const extra = { list_message_drafts: { drafts: [LENAR] }, ask_list_threads: [], list_previews: [], set_draft_state: null, set_draft_body: null, set_draft_version: null, send_message: null };
      if (viewport === "desktop") {
        await page.setViewportSize(VIEWPORTS.desktop);
        await mountView(page, { view: "sessions", chatView: "dashboard", invoke: { ...FEED_INVOKE, ...extra, load_history_page: pageOf(DRAFT_HISTORY) } });
        await installFeedMarks(page, {});
        await openChat(page, SESSION.session_id);
      } else {
        await page.setViewportSize(VIEWPORTS.phone);
        await mountViewPhone(page, {
          view: "sessions",
          invoke: { ...FEED_INVOKE, ...PHONE_MAIN, ...extra, load_history_page: pageOf(DRAFT_HISTORY), answers_state: phoneMarks({}),
            feed_mark: { dismissed: {}, restored: {} }, feed_context: { started_by: null, earlier: [], has_more: false } },
        });
        await openChat(page, "main");
      }
      const c = page.locator(viewport === "phone" ? "#session-pane .cdash-left .fd-row[data-kind='draft']" : "#session-pane .cdash .cdash-feed .fd-row[data-kind='draft']");
      await c.waitFor();
      const press = (l: Locator) => (viewport === "phone" ? l.tap() : l.click());
      await press(c.locator(".fd-dr-text"));
      await c.locator(".fd-dr-askbtn").waitFor();
      if (ask) {
        await press(c.locator(".fd-dr-askbtn"));
        await c.locator("[data-dr-ask-field]").fill("make it shorter");
        await page.waitForTimeout(500);
      }
      return { crop: c };
    },
  };
}

// ---- one card per job ----------------------------------------------------------------------------------------------

const MIN = 60_000;
/** A sub of the main chat that finished, and the card its finish drew (daemon/subchats/card_log.rs). */
const jobSub = (id: string, name: string, pid: number) =>
  sessionInstance({ session_id: id, name, pid, cwd: "C:/Projects/conductor", project_id: "p-cc", subchat_of: "main", subchat_finished: true, awaiting: "done" } as never);
const jobFinish = (sub: string, name: string, minAgo: number, verdict: string, facts: Record<string, unknown>, round = 1) => ({
  id: `jf-${sub}-${round}`, ts: NOW - minAgo * MIN, parent_id: "main", kind: "finish", sub_id: sub, sub_name: name, round, model: "sonnet", effort: "high",
  verdict, tone: "good", text: "Done.", points: [], done: [], not_done: [], waiting_on: [], your_move: ["Check it on the phone"], facts, sum: null, set_key: null,
});
const NOT_MERGED = { merged: false, merged_into: "master", commits: 2 };
const RED = { test: { state: "failed", command: "pnpm vitest run", summary: "2 failed" }, merged: true };
const CLEAN = { merged: true, merged_into: "master", commits: 1, test: { state: "passed" } };
/** One report, then the status call that closes its turn: a turn's sends fold into one Feed row, a job's reports come turns apart. */
const own = (verdict: string, text: string, minAgo: number, id: string) => [
  ...tool(SEND, { kind: "report", verdict, tone: "good", text }, NOW - minAgo * MIN, id),
  ...tool(STATUS, { status: "done" }, NOW - minAgo * MIN + 1000, `${id}s`),
];

/** Copied from the two real Feeds: the sc-57021 / sc-57057 cluster the other project showed. */
const CLUSTER = {
  history: [
    user("fix the hover card and the invite copy", NOW - 70 * MIN),
    ...own("Filed, fixed, committed", "sc-57021 is filed and the hover fix is committed.", 45, "c1"),
    ...own("BE confirmed, sc-57062 filed", "The backend matches what the page sends.", 25, "c2"),
    ...own("Pushed, both to Testing", "sc-57021 and sc-57057 are on Testing now.", 10, "c3"),
  ],
  subs: [jobSub("s1", "sc-57021 hover card", 301), jobSub("s2", "sc-57057 invite modal copy", 302)],
  cards: [
    jobFinish("s1", "sc-57021 hover card", 50, "Hover fix done, tests red", RED),
    jobFinish("s1", "sc-57021 hover card", 30, "Hover fix done and merged", CLEAN, 2),
    jobFinish("s2", "sc-57057 invite modal copy", 40, "Copy fixed, branch not merged", NOT_MERGED),
  ],
};

/** The answer topic twice, a turn apart: one card carrying "1 update" (the chat's own answers fold by kind). */
const FOLDED = {
  history: [
    user("is the board id stored per project?", NOW - 40 * MIN),
    ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, NOW - 39 * MIN, "fo1"),
    ...tool(STATUS, { status: "done" }, NOW - 39 * MIN + 1000, "fo1s"),
    user("and the tunnel?", NOW - 20 * MIN),
    ...tool(SEND, { kind: "answer", verdict: "The tunnel is a separate row", text: "It has its own key." }, NOW - 19 * MIN, "fo2"),
    ...tool(STATUS, { status: "done" }, NOW - 19 * MIN + 1000, "fo2s"),
    ...tool(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 2 * MIN, "fo3"),
    ...tool(STATUS, { status: "done" }, NOW - 2 * MIN + 1000, "fo3s"),
  ],
};

/** Copied from this chat's own ten finishes: three Feed-card subs, two phone-link subs and the rest alone. */
const TEN = {
  history: [user("do the batch", NOW - 120 * MIN)],
  subs: [
    ["s1", "Feed cards: Reply and Close"], ["s2", "Feed cards: sub icon hover"], ["s3", "Feed cards: History pages"], ["s4", "Phone link: longer grace"],
    ["s5", "Phone link: quiet fresh start"], ["s6", "Rodge drafts preview"], ["s7", "Question text img tag"], ["s8", "Visual reviewer"], ["s9", "Brain vault sync"], ["s10", "Ask dedupe"],
  ].map(([id, name], i) => jobSub(id!, name!, 400 + i)),
  cards: [
    jobFinish("s1", "Feed cards: Reply and Close", 110, "Close and Reply built, tests red", RED),
    jobFinish("s1", "Feed cards: Reply and Close", 90, "Close and Reply built", CLEAN, 2),
    jobFinish("s2", "Feed cards: sub icon hover", 80, "Hover tooltip built, not merged", NOT_MERGED),
    jobFinish("s3", "Feed cards: History pages", 70, "History pages of ten, not merged", NOT_MERGED),
    jobFinish("s4", "Phone link: longer grace", 60, "Grace 30 min, not merged", NOT_MERGED),
    jobFinish("s5", "Phone link: quiet fresh start", 50, "Fresh start built, not merged", NOT_MERGED),
    jobFinish("s6", "Rodge drafts preview", 40, "Preview built, not merged", NOT_MERGED),
    jobFinish("s7", "Question text img tag", 30, "Tag fix built, not merged", NOT_MERGED),
    jobFinish("s8", "Visual reviewer", 20, "Reviewer built, not merged", NOT_MERGED),
    jobFinish("s9", "Brain vault sync", 15, "Sync built, not merged", NOT_MERGED),
    jobFinish("s10", "Ask dedupe", 10, "Dedupe built, not merged", NOT_MERGED),
  ],
};

interface MainOpts {
  history: unknown[];
  subs?: ReturnType<typeof jobSub>[];
  cards?: unknown[];
  /** Extra rpc answers on top of the main chat's own (reminders, pending prompts, drafts ...). */
  invoke?: InvokeMap;
  dismissed?: Record<string, number>;
  seen?: Record<string, number>;
  gone?: Record<string, { reason: string; at: number; batch: string | null }>;
  /** False when the Feed may draw no card at all (a card that moved to History). */
  rows?: boolean;
}

/** The project's main chat, opened on its Feed (desktop dashboard, or the phone's first swipe page): the one opener the
 *  per-kind, job, reopened and day-change scenes share. */
async function openMain(page: Page, viewport: Viewport, o: MainOpts): Promise<void> {
  const rows = [MAIN, ...(o.subs ?? [])];
  const invoke: InvokeMap = {
    ...FEED_INVOKE, list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
    list_subchat_cards: o.cards ?? [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] },
    load_history_page: pageOf(o.history), ...(o.invoke ?? {}),
  };
  await page.setViewportSize(VIEWPORTS[viewport]);
  if (viewport !== "phone") {
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
    await installFeedMarks(page, { dismissed: o.dismissed ?? {}, seen: o.seen, gone: o.gone });
    await openChat(page, "main");
  } else {
    const marks = { read: {}, threads: {}, questions: [], dismissed: o.dismissed ?? {}, restored: {}, seen: o.seen ?? {}, pinned: {}, muted: {}, ticked: {}, gone: o.gone ?? {}, recaps: [] };
    await mountViewPhone(page, { view: "sessions", invoke: { ...invoke, answers_state: marks, feed_mark: { dismissed: {}, restored: {} }, feed_context: { started_by: null, earlier: [], has_more: false } } });
    await openChat(page, "main");
  }
  if (o.rows === false) { await page.locator("#session-pane .cdash").first().waitFor(); await page.waitForTimeout(800); return; }
  await page.locator(viewport === "phone" ? "#session-pane .cdash-left .fd-row[data-fd-key]" : "#session-pane .cdash .cdash-feed .fd-row[data-fd-key]").first().waitFor();
  await page.waitForTimeout(600);
}

function jobsState(job: typeof CLUSTER, description: string): SceneState {
  return {
    description,
    viewports: ["phone", "desktop"],
    async run(page, viewport) {
      await openMain(page, viewport, job);
      return { crop: feedOf(page, viewport) };
    },
  };
}

/** Taps on the phone, clicks on the desktop. */
const press = (viewport: Viewport, l: Locator) => (viewport === "phone" ? l.tap() : l.click());

const FEED_JOBS: Scene = {
  name: "feed-jobs",
  description: "The Feed of a main chat whose subs and reports are about the same jobs (one card per job)",
  states: {
    cluster: jobsState(CLUSTER, "The sc-57021 / sc-57057 cluster: sub finishes and the chat's own reports of the same tickets"),
    ten: jobsState(TEN as typeof CLUSTER, "Ten sub finishes of one main chat, several of them about the same job"),
    "updates-open": {
      description: "The folded card's \"N updates\" opened: every member listed under the card, nothing clipped",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, FOLDED);
        const f = feedOf(page, viewport);
        const card = f.locator(".fd-row", { has: page.locator(".fd-upd-t") }).first();
        await press(viewport, card.locator(".fd-upd-t"));
        await page.waitForTimeout(500);
        return { crop: card };
      },
    },
    "sub-icon-hover": {
      description: "Pointer on a sub's icon in the Plan card (desktop): the tip with the sub's name, model and effort, state and job type, inside the window",
      viewports: ["desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, CLUSTER);
        await page.locator(".pf-host .pf-ti[data-chat-menu-id]").first().hover();
        await page.locator(".sx-hover-card").first().waitFor();
        await page.waitForTimeout(400);
      },
    },
    "closed-card": {
      description: "A card after Close: it leaves the Feed and the rest closes up with no hole",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, FOLDED);
        const f = feedOf(page, viewport);
        const card = f.locator(".fd-row", { has: page.locator(".fd-upd-t") }).first();
        if (viewport === "desktop") await card.hover();
        await press(viewport, card.locator('[data-act="fd-x"]'));
        await page.waitForTimeout(900);
        return { crop: f };
      },
    },
  },
};

const FEED: Scene = {
  name: "feed",
  description: "The Feed cards of a chat: phone (a main chat, first swipe page) and desktop dashboard",
  states: {
    "day-clear": {
      description: "Two day headers (Yesterday, Today), each with its quiet Clear, over two cards each",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await open(page, viewport, { history: TWO_DAYS });
        return { crop: feedOf(page, viewport).locator(".fd-day").first() };
      },
    },
    "day-clear-hover": {
      description: "Pointer on a day header's Clear (desktop): the hover look of the button",
      viewports: ["desktop"],
      async run(page, viewport) {
        await open(page, viewport, { history: TWO_DAYS });
        const head = feedOf(page, viewport).locator(".fd-day").first();
        await head.hover();
        await head.locator(".fd-day-clear").hover();
        await page.waitForTimeout(300);
        return { crop: head };
      },
    },
    "reply-close": {
      description: "Reply and Close on a card: always shown on the phone, shown in place of the time on a desktop hover",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await open(page, viewport, { history: TWO_DAYS });
        const card = (viewport === "phone" ? phoneCard : deskCard)(page, "Trello is in");
        if (viewport === "desktop") { await card.hover(); await page.waitForTimeout(300); }
        return { crop: card };
      },
    },
    "reply-close-rest": {
      description: "The same card with the pointer elsewhere (desktop): the time shows and the two buttons take no room",
      viewports: ["desktop"],
      async run(page, viewport) {
        await open(page, viewport, { history: TWO_DAYS });
        await page.mouse.move(5, 5);
        await page.waitForTimeout(300);
        return { crop: deskCard(page, "Trello is in") };
      },
    },
    "draft-ask-again": draftAskState(false, "A draft card opened: Ask again beside the version chip, its note box closed"),
    "draft-ask-again-open": draftAskState(true, "The draft card's Ask again note box open with a note typed"),
    idle: {
      description: "The Feed as it first draws, nothing touched",
      viewports: ["phone", "desktop"],
      async run(page, viewport) { await open(page, viewport); },
    },
    "old-data": {
      description: "A chat whose stored marks predate the topic cards (only the legacy `read` map)",
      viewports: ["phone", "desktop"],
      async run(page, viewport) { await open(page, viewport, true); },
    },
    hover: {
      description: "Pointer resting on a card (hover buttons)",
      viewports: ["desktop"],
      async run(page, viewport) {
        await open(page, viewport);
        const card = deskCard(page, "Yes, per project");
        await card.hover();
        await page.waitForTimeout(300);
        return { crop: card };
      },
    },
    menu: {
      description: "The card menu opened with a right click",
      viewports: ["desktop"],
      async run(page, viewport) {
        await open(page, viewport);
        await deskCard(page, "Trello is in").click({ button: "right", position: { x: 140, y: 14 } });
        await page.locator(".fd-menu:not(.is-closing)").waitFor();
        await page.waitForTimeout(300);
      },
    },
    pressed: {
      description: "A finger resting on a card, not moved (pressed state)",
      viewports: ["phone"],
      async run(page, viewport) {
        await open(page, viewport);
        const row = phoneCard(page, "Trello is in");
        const box = (await row.boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: Math.round(box.x + 160), y: Math.round(box.y + box.height / 2) }] });
        await page.waitForTimeout(250);
        return { crop: row, release: async () => { await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); } };
      },
    },
    ...Object.fromEntries([-0.25, -0.6, 0.25, 0.6].map((x) => swipeAt(x, false))),
    ...Object.fromEntries([-0.25, -0.6, -0.75, 0.25, 0.6, 0.75].map((x) => swipeAt(x, true))),
    "pressed-mouse": {
      description: "The mouse button held down on a card, not released (pressed state on desktop)",
      viewports: ["desktop"],
      async run(page, viewport) {
        await open(page, viewport);
        const card = deskCard(page, "Trello is in");
        const box = (await card.boundingBox())!;
        await page.mouse.move(box.x + 160, box.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(250);
        return { crop: card, release: async () => { await page.mouse.up(); } };
      },
    },
    "history-first-page": historyState(0, "History tab with 25 cleared topics: the first page, ten lines and the quiet \"Show 10 more\""),
    "history-after-scroll": historyState(1, "History after one scroll to the end of the list: twenty lines"),
    "history-end": historyState(2, "History scrolled to its very end: all 25 lines and the end hint"),
    "history-filter-open": {
      description: "History with the Filter button at the header's right end opened: its options show under the header, the lines move down, nothing clipped",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openHistory(page, viewport);
        const f = feedOf(page, viewport);
        const btn = f.locator(".fd-hf-btn");
        await (viewport === "phone" ? btn.tap() : btn.click());
        await f.locator(".fd-hf-opt").first().waitFor();
        await page.waitForTimeout(350);
      },
    },
    "history-filter-active": {
      description: "History narrowed by one filter: the count beside Filter and Clear filter, both at the header's right end, no wrap",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openHistory(page, viewport);
        const f = feedOf(page, viewport);
        const btn = f.locator(".fd-hf-btn");
        await (viewport === "phone" ? btn.tap() : btn.click());
        const opt = f.locator(".fd-hf-opt").first();
        await opt.waitFor();
        await (viewport === "phone" ? opt.tap() : opt.click());
        await page.waitForTimeout(350);
      },
    },
    "project-switch": switchState(),
    "long-title": {
      description: "A card with a very long title, a long unbroken link in its text and a next card beside it",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await open(page, viewport, { history: LONG_HISTORY });
        return { crop: (viewport === "phone" ? page.locator("#session-pane .cdash-left .fd-row") : page.locator("#session-pane .cdash .cdash-feed .fd-row")).first() };
      },
    },
    empty: {
      description: "A chat with nothing in its Feed",
      viewports: ["phone", "desktop"],
      async run(page, viewport) { await open(page, viewport, { history: [], rows: false }); },
    },
  },
};

// ---- any other view, by its route hash -------------------------------------------------------------------------

/** A scene for a plain route hash ("settings", "schedule", ...): the view mounted on the boot seed, idle only.
 *  Enough for layout, centring and clipping of a view that needs no fixture; a view that does gets its own scene. */
function viewScene(view: string): Scene {
  return {
    name: view,
    description: `The "${view}" view on the harness boot seed (no view-specific data)`,
    states: {
      idle: {
        description: "The view as it first draws",
        viewports: ["phone", "desktop"],
        async run(page, viewport) {
          await page.setViewportSize(VIEWPORTS[viewport]);
          await (viewport === "phone" ? mountViewPhone(page, { view }) : mountView(page, { view }));
          await page.waitForTimeout(800);
        },
      },
    },
  };
}

// ---- the composer's activity icon and its tip ------------------------------------------------------------------

const ICON_PATH = "C:/Users/tecno/Desktop/Projects/claude_conductor/src/views/sessions/chat-dashboard/status-icon-hover-tip.ts";
const iconUser = user("Check the modal.", NOW - 83_000);
const iconCall = (tool_name: string, input: Record<string, unknown>, done = false) => [
  { type: "tool_use", tool_name, input, id: "ic1", timestamp: NOW - 80_000, parent_tool_use_id: null },
  ...(done ? [{ type: "tool_result", tool_use_id: "ic1", output: { type: "text", text: "ok" }, is_error: false, timestamp: NOW - 70_000 }] : []),
];

/** The chat's composer with its status icon: `events` is what the chat has said, `busy` whether a turn runs, `hover`
 *  rests the pointer on the icon (desktop only: a finger has no hover, so the phone shows the icon as it is). */
function iconState(description: string, events: unknown[], busy: boolean, hover: boolean, viewports: Viewport[] = ["desktop"]): SceneState {
  return {
    description,
    viewports,
    async run(page, viewport) {
      const sess = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc", busy, awaiting: null });
      const invoke: InvokeMap = {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess], get_active_sessions: [sess], list_subchats_on: ["main"],
        list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        load_history_page: pageOf(events),
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      };
      await page.setViewportSize(VIEWPORTS[viewport]);
      if (viewport === "phone") {
        await mountViewPhone(page, { view: "sessions", invoke });
        await openChat(page, "main");
      } else {
        await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
        await openChat(page, "main");
      }
      await page.locator("#session-pane .session-composer").first().waitFor();
      await page.waitForTimeout(600);
      const icon = page.locator("#session-pane .composer-shell .cs-ib");
      if (hover) { await icon.hover(); await page.waitForTimeout(450); }
      return { crop: page.locator("#session-pane .composer-shell") };
    },
  };
}

const STATUS_ICON: Scene = {
  name: "status-icon",
  description: "The activity icon at the composer's bottom left: its rest and hover, and the tip's rows for each thing Claude can be doing",
  states: {
    rest: iconState("Claude is running a command, the pointer is away: the working glyph bare in the empty box", [iconUser, ...iconCall("PowerShell", { command: "rg -n prompt-card src" })], true, false, ["desktop", "phone"]),
    "hover-idle": iconState("Nothing is running, the pointer on the icon: the circle lights, the tip says Idle", [iconUser], false, true),
    "hover-thinking": iconState("Only thinking (no file, no command): the tip says so plainly, with its clock", [iconUser], true, true),
    "hover-reading": iconState("Reading a file with a long path: the path is cut in the middle, its end kept", [iconUser, ...iconCall("Read", { file_path: ICON_PATH })], true, true),
    "hover-command": iconState("Running a long command: cut in the middle in the second row", [iconUser, ...iconCall("PowerShell", { command: "pnpm vitest run --poolOptions.threads.maxThreads=5 --poolOptions.threads.minThreads=1 tests/status-line.test.mjs" })], true, true),
    "hover-between": iconState("A call just returned and nothing new started: the tip says Claude is thinking it over", [iconUser, ...iconCall("Read", { file_path: ICON_PATH }, true)], true, true),
  },
};

// ---- one state per Feed contract kind ------------------------------------------------------------------------------

const KIND_T = NOW - 3 * MIN;
const MAIN_ID = MAIN.session_id;
/** The page the `page` state's card shows, and the document its thumbnail stages. */
const PAGE_PREVIEW = { id: "pv1", slug: "header-variants", title: "Header options", source: "chat", session_id: MAIN_ID, version: 1, created_at: new Date(KIND_T).toISOString() };
const PAGE_HTML = `<main style="padding:28px"><h1 style="margin:0 0 12px;font-size:34px">Header options</h1><p style="font-size:22px">Three header variants to compare.</p><div style="display:flex;gap:16px;margin-top:20px"><div style="flex:1;height:120px;border-radius:10px;background:#2a2a3a"></div><div style="flex:1;height:120px;border-radius:10px;background:#3a2a4a"></div><div style="flex:1;height:120px;border-radius:10px;background:#2a3a4a"></div></div></main>`;
/** One fixture per kind the Feed can draw today. release_failed, app_problem, self_fixed and voice_filed have no source in
 *  the page yet (only `feedKind` on a candidate names them and nothing sets it but release_shipped), so they have no state. */
const KIND_FIXTURES: Record<string, { description: string; open: MainOpts; history?: boolean }> = {
  question: {
    description: "question: a tiny yes/no waiting for Joe, with Yes, No and a reply box",
    open: { history: [], invoke: { list_pending_prompts: [{ id: "tiny-1", event: "question-requested", ts: 0, payload: { session_id: MAIN_ID, tiny: true, kind: "yes_no", questions: [{ question: "Ship the migration tonight?" }] } }], respond_tiny_question: { ok: true, delivered: true } } },
  },
  answer: {
    description: "answer: the chat's answer to what Joe asked",
    open: { history: [user("is the board id stored per project?", KIND_T - 60_000), ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own **board id**." }, KIND_T, "k-a1"), ...tool(STATUS, { status: "done" }, KIND_T + 1000, "k-a1s")] },
  },
  do_this: {
    description: "do_this: a thing only Joe can do, with a copyable step",
    open: { history: [user("set up Trello", KIND_T - 60_000), ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal.\n\n- Open Settings\n- Paste the key" }, KIND_T, "k-d1"), ...tool(STATUS, { status: "done" }, KIND_T + 1000, "k-d1s")] },
  },
  draft: {
    description: "draft: a message draft waiting to be sent, closed",
    open: { history: DRAFT_HISTORY, invoke: { list_message_drafts: { drafts: [{ ...LENAR, origin_session_id: MAIN_ID }] }, ask_list_threads: [], list_previews: [], send_message: null } },
  },
  reminder: {
    description: "reminder: a fired reminder with Done and Snooze",
    open: { history: [], invoke: { reminders_list: { ok: true, reminders: [{ id: "rem-1", text: "Send Bruno the estimate", topic: "the Stripe invoice", due_ms: NOW - 60_000, fired_ms: NOW - 30_000, state: "fired" }] }, reminder_done: { ok: true }, reminder_snooze: { ok: true }, reminder_undo: { ok: true } } },
  },
  problem: {
    description: "problem: a blocker, red edge",
    open: { history: [user("ship it", KIND_T - 60_000), ...tool(SEND, { kind: "blocker", verdict: "Stuck on the hook", tone: "bad", text: "A hook blocks every flutter command." }, KIND_T, "k-p1"), ...tool(STATUS, { status: "done" }, KIND_T + 1000, "k-p1s")] },
  },
  release_shipped: {
    description: "release_shipped: the gate sub's published finish, quiet green card",
    open: { history: [user("ship the release", KIND_T - 60_000)], subs: [jobSub("sub-gate", "release-gate", 600)], cards: [{
      id: "finish-gate", ts: KIND_T, parent_id: "main", kind: "finish", sub_id: "sub-gate", sub_name: "release-gate", round: 1, tone: "good",
      verdict: "Published 0.2.172", text: "The Windows and macOS builds are out.", points: [], done: [], not_done: [], waiting_on: [], your_move: [],
      facts: { pushed: true, merged: true, uncommitted: 0 }, sum: null, set_key: null,
    }] },
  },
  update: {
    description: "update: the chat's own report that asks nothing of Joe",
    open: { history: [user("add Trello", KIND_T - 60_000), ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, KIND_T, "k-u1"), ...tool(STATUS, { status: "done" }, KIND_T + 1000, "k-u1s")] },
  },
  page: {
    description: "page: a page the chat shows, with its Open button",
    open: { history: [user("show me header options", KIND_T - 60_000), ...tool(SEND, { kind: "artifact", verdict: "Header options", text: "Three header variants to compare.", preview: "header-variants" }, KIND_T, "k-g1"), ...tool(STATUS, { status: "done" }, KIND_T + 1000, "k-g1s")],
      // The card's thumbnail stages the page's document (get_preview, then render_preview_doc): without those two answers it draws a white blank.
      invoke: { list_previews: [PAGE_PREVIEW], get_preview: { ...PAGE_PREVIEW, html: PAGE_HTML }, render_preview_doc: `data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0;background:#15151e;color:#e0e0e0;font-family:system-ui">${PAGE_HTML}</body>`)}`, ask_list_threads: [] } },
  },
  sub_clean: {
    description: "sub_clean: a clean finish is never a Feed card, it sits in the History tab",
    history: true,
    open: { history: [user("do the batch", NOW - 120 * MIN)], subs: [jobSub("s1", "Footer fix", 701)], cards: [jobFinish("s1", "Footer fix", 30, "Footer fixed and merged", CLEAN)], rows: false },
  },
};

const KIND_STATES: Record<string, SceneState> = Object.fromEntries(Object.entries(KIND_FIXTURES).map(([name, k]) => [name.replace(/_/g, "-"), {
  description: k.description,
  viewports: ["phone", "desktop"] as Viewport[],
  async run(page: Page, viewport: Viewport): Promise<StateResult> {
    await openMain(page, viewport, k.open);
    const f = feedOf(page, viewport);
    if (k.history) {
      await press(viewport, f.locator('.fd-tab[data-tab="history"]'));
      await page.waitForTimeout(500);
    }
    return { crop: f };
  },
}]));

/** A chat three days on (topic-model.ts `olderThanCutoff`): what is quiet and older than two days leaves the Feed, unseen or not;
 *  what needs Joe stays however old. */
const AGE_DAY = 24 * 60 * MIN;
const ageHistory = (days: number) => [
  user("add Trello and check the hook", NOW - days * AGE_DAY - 60_000),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, NOW - days * AGE_DAY, "ag1"),
  ...tool(STATUS, { status: "done" }, NOW - days * AGE_DAY + 1000, "ag1s"),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on the hook", tone: "bad", text: "A hook blocks every flutter command." }, NOW - days * AGE_DAY + 60_000, "ag2"),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - days * AGE_DAY + 120_000, "ag3"),
  ...tool(STATUS, { status: "done" }, NOW - days * AGE_DAY + 121_000, "ag3s"),
];
const AGE_HISTORY = ageHistory(3);

const FEED_KINDS_SCENE: Scene = {
  name: "feed-kinds",
  description: "One Feed card per contract kind (10 of 14: four kinds have no source in the page yet), plus a reopened card and a next-day move",
  states: {
    ...KIND_STATES,
    "release-shipped-open": {
      description: "The shipped release card clicked open: that version's What's new lines in place of the sentence",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, KIND_FIXTURES.release_shipped!.open);
        const card = feedOf(page, viewport).locator(".fd-row").first();
        await press(viewport, card.locator(".fd-body"));
        await page.waitForTimeout(600);
        return { crop: card };
      },
    },
    reopened: {
      description: "A report Joe closed, then a newer report that lists work left undone: the card is back with one update",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        const at = (min: number) => NOW - min * MIN;
        await openMain(page, viewport, {
          history: [
            user("add Trello", at(40)),
            ...own("Trello is in", "Trello works next to Shortcut and Linear.", 30, "ro1"),
            ...tool(SEND, { kind: "report", verdict: "Tests failed after the merge", tone: "bad", text: "Two specs went red.", not_done: ["Fix the two red specs"] }, at(5), "ro2"),
            ...tool(STATUS, { status: "done" }, at(5) + 1000, "ro2s"),
          ],
          gone: { "own:report": { reason: "dismissed", at: at(20), batch: null } },
        });
        return { crop: feedOf(page, viewport) };
      },
    },
    "day-change-feed": {
      description: "Next day: a card seen yesterday has left the Feed, a card from today and a seen do_this stay",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        const y = new Date(NOW); const yesterday = new Date(y.getFullYear(), y.getMonth(), y.getDate() - 1, 12).getTime();
        await openMain(page, viewport, {
          history: [
            user("check both", yesterday - 60_000),
            ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear." }, yesterday, "dc1"),
            ...tool(STATUS, { status: "done" }, yesterday + 1000, "dc1s"),
            ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, yesterday + 60_000, "dc2"),
            ...tool(STATUS, { status: "done" }, yesterday + 61_000, "dc2s"),
            ...tool(SEND, { kind: "answer", verdict: "Nothing else", text: "That is all for today." }, NOW - 9 * MIN, "dc3"),
            ...tool(STATUS, { status: "done" }, NOW - 9 * MIN + 1000, "dc3s"),
          ],
          // Seen marks are keyed by topic (own:<kind>), the same keys the Feed writes.
          seen: { "own:report": yesterday + 300_000, "own:do_this": yesterday + 300_000 },
        });
        return { crop: feedOf(page, viewport) };
      },
    },
    "age-feed": {
      description: "Three days on: an unseen report from three days ago has left the Feed; a blocker and a do_this as old stay",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, { history: AGE_HISTORY });
        return { crop: feedOf(page, viewport) };
      },
    },
    "age-young": {
      description: "The same chat a day after: all three cards stand, the report too (what the Feed drew at any age before the two-day rule)",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, { history: ageHistory(1) });
        return { crop: feedOf(page, viewport) };
      },
    },
    "age-history": {
      description: "Three days on: the report that aged out of the Feed is a History line (tooltip: Older than 2 days)",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        await openMain(page, viewport, { history: AGE_HISTORY });
        const f = feedOf(page, viewport);
        await press(viewport, f.locator('.fd-tab[data-tab="history"]'));
        await f.locator(".fd-hl").first().waitFor();
        await page.waitForTimeout(400);
        return { crop: f };
      },
    },
    "day-change-history": {
      description: "Next day: the card that left the Feed is a History line with the reason Seen",
      viewports: ["phone", "desktop"],
      async run(page, viewport) {
        const y = new Date(NOW); const yesterday = new Date(y.getFullYear(), y.getMonth(), y.getDate() - 1, 12).getTime();
        await openMain(page, viewport, {
          history: [
            user("check", yesterday - 60_000),
            ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear." }, yesterday, "dc1"),
            ...tool(STATUS, { status: "done" }, yesterday + 1000, "dc1s"),
          ],
          seen: { "own:report": yesterday + 300_000 }, rows: false,
        });
        const f = feedOf(page, viewport);
        await press(viewport, f.locator('.fd-tab[data-tab="history"]'));
        await f.locator(".fd-hl").first().waitFor();
        await page.waitForTimeout(400);
        return { crop: f };
      },
    },
  },
};

// ---- Settings > Feed -----------------------------------------------------------------------------------------------

function settingsFeedState(description: string, feedKinds: Record<string, string>, openKind?: string): SceneState {
  return {
    description,
    viewports: ["phone", "desktop"],
    async run(page, viewport) {
      const invoke: InvokeMap = { get_settings: { theme: "void", poll_interval_secs: 900, feed_kinds: feedKinds }, save_settings: null, set_feed_kind: { ok: true } };
      await page.setViewportSize(VIEWPORTS[viewport]);
      await (viewport === "phone" ? mountViewPhone(page, { view: "settings-feed", invoke }) : mountView(page, { view: "settings-feed", invoke }));
      await page.locator(".view-settings-feed .ccs-trigger").first().waitFor();
      if (openKind) {
        await press(viewport, page.locator(`.kit-row[data-kind="${openKind}"] .ccs-trigger`));
        await page.locator(".ccs-pop:not(.is-leaving), .ccs-row").first().waitFor();
      }
      await page.waitForTimeout(500);
      return { crop: page.locator(".view-settings-feed") };
    },
  };
}

const SETTINGS_FEED: Scene = {
  name: "settings-feed",
  description: "Settings > Feed: the eight locked kinds with a lock, then one dropdown per quiet kind",
  states: {
    defaults: settingsFeedState("The page with nothing chosen: every quiet kind on its default", {}),
    chosen: settingsFeedState("Some quiet kinds moved to History and Hidden", { release_shipped: "history", update: "hidden", page: "history" }),
    "dropdown-open": settingsFeedState("A dropdown opened on a quiet kind: its three places, the current one marked", {}, "update"),
  },
};

// ---- the desktop app in a small window ---------------------------------------------------------------------------

/** Mounts the sessions view at the `narrow` size (mouse, no touch), or at `desktop` to measure the same surface wide.
 *  `chatView` picks the transcript or the dashboard. */
export async function openNarrow(page: Page, chatView: "messages" | "dashboard", pick: boolean, size: "narrow" | "desktop" = "narrow"): Promise<void> {
  await page.setViewportSize(VIEWPORTS[size]);
  const rows = [MAIN, sessionInstance({ session_id: "other", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" })];
  await mountView(page, {
    view: "sessions", chatView,
    invoke: {
      ...FEED_INVOKE, list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main", "other"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
      list_subchat_cards: [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] }, load_history_page: pageOf(HISTORY),
    },
  });
  await installFeedMarks(page, {});
  if (pick) await openChat(page, "main");
  // The click leaves the pointer over whatever the layout puts there next, which then draws its hover
  // (a message's time, a copy button): park it in the empty corner so a picture shows the rest state.
  await page.mouse.move(size === "narrow" ? 630 : 1270, 400);
  await page.waitForTimeout(700);
}

const NARROW: Scene = {
  name: "narrow",
  description: "The desktop app in a 640 px window (mouse, under the 768 px breakpoint): controls, tags and chips must keep their desktop size, not the phone's touch size",
  states: {
    chat: {
      description: "A chat's transcript with the composer holding a typed message",
      viewports: ["narrow"],
      async run(page) {
        await openNarrow(page, "messages", true);
        await page.locator("#session-pane .session-composer textarea, #session-pane .session-composer [contenteditable]").first().fill("make the tags a bit smaller").catch(() => {});
        return { crop: page.locator("#session-pane") };
      },
    },
    feed: {
      description: "The chat's dashboard Feed with its tabs, Clear all and card buttons",
      viewports: ["narrow"],
      async run(page) {
        await openNarrow(page, "dashboard", true);
        await page.locator("#session-pane .cdash .cdash-feed .fd-row[data-fd-key]").first().waitFor();
        return { crop: page.locator("#session-pane") };
      },
    },
  },
};

// ---- the Plan card ---------------------------------------------------------------------------------------------------
// Drawn through the app's own derive (features-model.ts) from instances and the done history, so the lines are the ones
// a real main chat gets. The agreed look is docs/design/plan-card-one-list.html; each state here is one of its states.

const SUB_CWD = { cwd: "C:/Projects/conductor", project_id: "p-cc" };
/** A sub of the main chat. `marker` names a numbered job ("Feed contract build sub 3 test"), so its siblings are one line. */
const planSub = (id: string, name: string, pid: number, over: Record<string, unknown>) =>
  sessionInstance({ session_id: id, name, pid, ...SUB_CWD, subchat_of: "main", busy: false, awaiting: null, ...over } as never);
/** The clock a fixture is drawn against: set when a fixture is built (`planFixture`), not at load, because a run of many
 *  scenes takes minutes and an age would drift past the one the agreed page shows. */
let planNow = NOW;
/** `minAgo` minutes before now, 20 s older so an age reads "12m" for the whole minute the scene runs in. */
const startedAgo = (minAgo: number): string => new Date(planNow - minAgo * MIN - 20_000).toISOString();
const finishedSub = (id: string, name: string, pid: number, minAgo: number) => planSub(id, name, pid, { subchat_finished: true, awaiting: "done", started_at: startedAgo(minAgo) });
const workingSub = (id: string, name: string, pid: number, minAgo: number) => planSub(id, name, pid, { busy: true, started_at: startedAgo(minAgo) });
const queuedSub = (id: string, name: string, pid: number, behind: string, waitsOn: string[]) =>
  planSub(id, name, pid, { started_at: null, progress: { plan: null, state_since: null, waiting_for: behind, waits_on: waitsOn } });

const feedJob = () => [
  finishedSub("fc1", "Feed contract build sub 1 build", 801, 62),
  finishedSub("fc2", "Feed contract build sub 2 test", 802, 55),
  workingSub("fc3", "Feed contract build sub 3 build", 803, 40),
  queuedSub("fc4", "Feed contract build sub 4 build", 804, "Feed contract build", []),
  queuedSub("fc5", "Feed contract build sub 5 build", 805, "Feed contract build", []),
  queuedSub("fc6", "Feed contract build sub 6 review", 806, "Feed contract build", []),
  queuedSub("fc7", "Feed contract build sub 7 build", 807, "Feed contract build", []),
];
const planJob = () => [workingSub("pl1", "Plan card: no tabs sub 1 plan", 810, 0)];
const phoneJob = () => [
  finishedSub("ph1", "Phone app fluidity sub 1 plan", 820, 90),
  ...["build", "build", "build", "build", "build", "build", "build", "test"].map((k, i) => queuedSub(`ph${i + 2}`, `Phone app fluidity sub ${i + 2} ${k}`, 821 + i, "Feed contract build", ["fc3"])),
];

/** Joe's game project (2026-12-18): "Tower site" has one finished-but-open sub (the daemon's history holds its finish, its chat
 *  stayed open and its row reads stopped), "Game polish round" one working sub among queued ones, "Character look round" and
 *  "Tower model upload" only queued ones. */
const gameJob = () => {
  const round = (id: string, n: number) => queuedSub(id, `Game polish round sub ${n} build`, 840 + n, "Game polish round sub 1 house", ["gp1"]);
  return [
    planSub("tw1", "Tower site", 830, { started_at: startedAgo(600), progress: { plan: null, state_since: new Date(planNow - 540 * MIN).toISOString() } }),
    workingSub("gp1", "Game polish round sub 1 house", 841, 120),
    ...Array.from({ length: 18 }, (_, i) => round(`gp${i + 2}`, i + 2)),
    finishedSub("cl1", "Character look round sub 1 mock", 870, 300),
    finishedSub("cl2", "Character look round sub 2 gen", 871, 280),
    queuedSub("cl3", "Character look round sub 3 build", 872, "Game polish round sub 1 house", ["gp1"]),
    queuedSub("cl4", "Character look round sub 4 review", 873, "Game polish round sub 1 house", ["gp1"]),
    queuedSub("tm1", "Tower model upload", 880, "Game polish round sub 1 house", ["gp1"]),
  ];
};
const gameDone = () => [{ sub_id: "tw1", name: "Tower site", finished_at: todayAt(5), started_at: planNow - 600 * MIN, verdict: "Tower site done, Joe approved", tone: "good", kind: "build" }];

/** A finish this many minutes ago, kept inside today however early the run is. */
const todayAt = (min: number): number => {
  const midnight = new Date(planNow).setHours(0, 0, 0, 0);
  return planNow - 20_000 - Math.min(min * MIN, Math.max(MIN, 0.95 * (planNow - midnight) * (min / 540)));
};
/** One finished feature: a record per chat, the first kind the earliest to start and finish, as the trail reads them. */
const doneRec = (name: string, kinds: string[], at: number, i: number) =>
  kinds.map((k, j) => ({ sub_id: `d${i}-${j}`, name, feature: name, finished_at: at - (kinds.length - 1 - j) * 60_000, started_at: at - (kinds.length - j) * 600_000, verdict: "Done", tone: "good", kind: k }));
const TODAY_FEATURES = [
  ["Draft card buttons", ["plan"], 12], ["What's new pictures", ["build"], 60], ["Feed contract planning", ["plan", "plan"], 120], ["Release 0.2.172", ["gate", "release", "gate"], 180],
  ["Composer activity icon", ["build"], 240], ["History look fixes", ["build"], 300], ["Important item kept in Feed", ["fix"], 300], ["Retry on network errors", ["build", "review"], 360],
  ["Todo day plan", ["plan"], 420], ["Chats see the idle Mac", ["build"], 480], ["No project on every OS", ["build"], 540], ["Recorder auto-triage plan", ["plan"], 540],
] as [string, string[], number][];
/** The first `n` features of today, as done-history records. */
const doneToday = (n = TODAY_FEATURES.length) => TODAY_FEATURES.slice(0, n).flatMap(([name, kinds, min], i) => doneRec(name, kinds, todayAt(min), i));
const doneYesterday = () => ([["Feed one card per job", ["build", "review"]], ["Sub hover card", ["build"]], ["Feed History tab", ["build", "fix"]], ["Gaming pause mark", ["fix"]]] as [string, string[]][])
  // Just after yesterday's midnight, so the age reads "1d" (a day or more) and the day line still reads Yesterday.
  .flatMap(([n, k], i) => doneRec(n, k, new Date(planNow).setHours(0, 0, 0, 0) - 24 * 3_600_000 + (75 - 15 * i) * MIN, 50 + i));

export interface PlanFixture { subs: ReturnType<typeof planSub>[]; done: unknown[] }
/** The Plan card's fixtures by name, built against the clock of this call. */
export function planFixture(name: string): PlanFixture {
  planNow = Date.now();
  switch (name) {
    case "many": return { subs: [...feedJob(), ...planJob(), ...phoneJob()], done: [...doneToday(), ...doneYesterday()] };
    case "running-only": return { subs: [...feedJob(), ...planJob()], done: [] };
    case "running-done": return { subs: planJob(), done: [...doneToday(3), ...doneYesterday()] };
    case "calm": return { subs: [], done: [...doneToday(), ...doneYesterday()] };
    case "game-lines": return { subs: gameJob(), done: gameDone() };
    case "one-line": return { subs: planJob(), done: [] };
    default: return { subs: [], done: [] };
  }
}

/** The kind a sub's brief stores, by sub id: a name's first kind word would make every "Feed contract build" sub a build. */
const PLAN_KINDS: Record<string, string> = { fc2: "test", fc6: "review", ph1: "plan", ph9: "test" };

export async function openPlan(page: Page, viewport: Viewport, fixture: PlanFixture): Promise<Locator> {
  // The desktop mock invoke answers one brief for every sub; this wraps it once the harness installs it, so each sub
  // reads its own kind. The phone's rpc route takes a function per method instead (below).
  await page.addInitScript((kinds) => {
    type Tauri = { core: { invoke: (cmd: string, args?: Record<string, string>) => Promise<unknown> } };
    let tauri: Tauri | undefined;
    Object.defineProperty(window, "__TAURI__", {
      configurable: true,
      get: () => tauri,
      set: (v: Tauri) => {
        tauri = v;
        const inner = v.core.invoke;
        v.core.invoke = (cmd: string, args?: Record<string, string>) => {
          if (cmd !== "get_sub_brief") return inner(cmd, args);
          const kind = kinds[args?.session_id ?? args?.sessionId ?? ""] ?? null;
          return Promise.resolve({ brief: kind ? { task: "", goal: "", done_when: "", kind } : null });
        };
      },
    });
  }, PLAN_KINDS);
  await openMain(page, viewport, {
    history: [], subs: fixture.subs, rows: false,
    invoke: {
      list_done_history: { subs: fixture.done, total: fixture.done.length + (fixture.done.length > 0 ? 3 : 0) },
      get_sub_brief: (p?: Record<string, string>) => { const kind = PLAN_KINDS[p?.session_id ?? ""]; return { brief: kind ? { task: "", goal: "", done_when: "", kind } : null }; },
    },
  });
  const card = page.locator("#session-pane .cdash-plan");
  await card.locator(".pf-list").waitFor();
  // Park the pointer on the empty corner so a picture shows the rest state, then let the fade-in end.
  await page.mouse.move(1270, 600);
  await page.waitForTimeout(600);
  return card;
}

const planState = (fixture: string, description: string, viewports: Viewport[] = ["desktop", "phone"], more?: (page: Page, card: Locator, viewport: Viewport) => Promise<void>): SceneState => ({
  description,
  viewports,
  async run(page, viewport) {
    const card = await openPlan(page, viewport, planFixture(fixture));
    if (more) await more(page, card, viewport);
    return { crop: card };
  },
});

const PLAN_CARD: Scene = {
  name: "plan-card",
  description: "The Plan card of a main chat against the agreed page (docs/design/plan-card-one-list.html): one scrolling list, RUNNING, QUEUED, then Done by day",
  states: {
    many: planState("many", "Two running jobs, one queued job, today and yesterday: nine lines high, scrolled to the top, the bottom fade on"),
    "many-scrolled": planState("many", "Scrolled 120 px: the Queued line stuck at the top with its hairline and the fade under it", ["desktop"], async (page, card) => {
      await card.locator(".pf-list").evaluate((e) => { e.scrollTop = 120; });
      await page.waitForTimeout(400);
    }),
    "running-only": planState("running-only", "Only running lines: no Done, no Queued"),
    "running-done": planState("running-done", "One running line and Done under it, nothing queued: Done titles sit back at .6"),
    calm: planState("calm", "Nothing running or queued: Done titles at full strength"),
    "game-lines": planState("game-lines", "Joe's game project: the finished-but-open Tower site sits Done under Today, Game polish round (one working, 18 queued) is one Running line, the all-queued jobs are Queued"),
    "one-line": planState("one-line", "A single line: the card keeps its nine-line height"),
    empty: planState("empty", "Nothing at all: the dashed circle and No chats yet, same height"),
    "hover-count": planState("many", "Pointer on the Running line: the count sentence at the far right after the 250 ms pause", ["desktop"], async (page, card) => {
      await card.locator(".pf-sec").first().hover();
      await page.waitForTimeout(700);
    }),
    "hover-wait": planState("many", "Pointer on the queued line's arrow: \"after <job>\" over its trail and that job's title lit", ["desktop"], async (page, card) => {
      await card.locator(".pf-wait").first().hover();
      await page.waitForTimeout(500);
    }),
    // The agreed page's "show the hover states" switch: every count sentence out and the queued arrow asked at once.
    hover: planState("many", "Every section line's count sentence shown (the tap class stands for the pause) and the queued arrow pointed at", ["desktop"], async (page, card) => {
      await card.locator(".pf-sec").evaluateAll((els) => els.forEach((e) => e.classList.add("is-tap")));
      await card.locator(".pf-wait").first().hover();
      await page.waitForTimeout(600);
    }),
    "hover-line": planState("many", "Pointer on the first running line: brighter text only, the icon tints kept", ["desktop"], async (page, card) => {
      await card.locator(".pf-feat .pf-row").first().hover({ position: { x: 40, y: 16 } });
      await page.waitForTimeout(400);
    }),
    tap: planState("many", "A finger taps the Running line (its count shows) and then the queued arrow (\"after <job>\"), real touch", ["phone"], async (page, card) => {
      await card.locator(".pf-sec").first().tap();
      await card.locator(".pf-wait").first().tap();
      await page.waitForTimeout(600);
    }),
  },
};

// ---- the Jarvis screen -----------------------------------------------------------------------------------------------
// The Jarvis chat's dashboard (docs/design/jarvis-dashboard/plan.md slice S4, .for_bepy/jarvis-home-build/plan.md round
// R5a, R7): every project's asks as Feed cards above the news, and the Projects card, drawn through the app's own derive
// from an instance list, a mocked attention queue and each project's snapshot. The agreed pictures of the desktop card
// are docs/design/jarvis-projects-card/r8-*.png; the phone keeps P1 (docs/design/jarvis-dashboard/layout-v6-projects-variants.png).

const JV_ID = "jarvis";
const jvChat = (id: string, name: string, pid: number, cwd: string, project_id: string, over: Record<string, unknown> = {}) =>
  sessionInstance({ session_id: id, name, pid, cwd, project_id, busy: false, awaiting: null, ...over } as never);
const jvSub = (main: string, id: string, name: string, pid: number, cwd: string, project_id: string, over: Record<string, unknown> = {}) =>
  jvChat(id, name, pid, cwd, project_id, { subchat_of: main, ...over });
const jvWorking = { busy: true, started_at: new Date(NOW - 20 * MIN).toISOString() };
const jvAsking = { awaiting: "question" };
const jvQueued = { progress: { plan: null, state_since: null, waiting_for: "Conductor build", waits_on: [] } };
/** A sub that finished 20 minutes ago and was never opened: the Projects card keeps its green check for a day. */
const jvFinished = { subchat_finished: true, awaiting: "done", progress: { plan: null, state_since: new Date(NOW - 20 * MIN).toISOString() } };

const CC = "C:/Projects/conductor";
const SITE = "C:/Projects/sir-site";
const RODGE = "C:/Projects/rodge";
const REC = "C:/Projects/recorder";
export const JARVIS_ROWS = [
  jvChat(JV_ID, "Jarvis", 900, "C:/Projects/jarvis", "p-jv", { jarvis: true }),
  // Conductor: ten chats, so the P1 row ends in "+4" and a hidden chat still works.
  jvChat("cc", "Conductor", 901, CC, "p-cc", { ...jvWorking }),
  jvSub("cc", "cc1", "Feed contract build sub 1 build", 902, CC, "p-cc", jvWorking),
  jvSub("cc", "cc2", "Plan card sub 2 build", 903, CC, "p-cc", jvWorking),
  jvSub("cc", "cc3", "Jarvis screen sub 3 review", 904, CC, "p-cc", jvAsking),
  jvSub("cc", "cc4", "Mode popup sub 4 test", 905, CC, "p-cc", jvWorking),
  jvSub("cc", "cc5", "Release gate sub 5 gate", 906, CC, "p-cc", jvQueued),
  jvSub("cc", "cc6", "Phone sub 6 build", 907, CC, "p-cc", jvQueued),
  jvSub("cc", "cc7", "Voice sub 7 build", 908, CC, "p-cc", jvQueued),
  jvSub("cc", "cc8", "Hosted voices sub 8 build", 909, CC, "p-cc", jvQueued),
  jvSub("cc", "cc9", "Mode popup sub 9 plan", 910, CC, "p-cc", jvFinished),
  // Site: one running, two waiting.
  jvChat("site", "Sir site", 911, SITE, "p-site", { ...jvWorking }),
  jvSub("site", "st1", "Landing page sub 1 build", 912, SITE, "p-site", jvQueued),
  jvSub("site", "st2", "Landing page sub 2 review", 913, SITE, "p-site", jvQueued),
  // Rodge: one asking.
  jvChat("rodge", "rodge", 914, RODGE, "p-rodge", { ...jvWorking }),
  jvSub("rodge", "rg1", "Triage sub 1 build", 915, RODGE, "p-rodge", jvAsking),
  // Recorder: only the main chat runs.
  jvChat("rec", "Recorder", 916, REC, "p-rec", { ...jvWorking }),
];
const jvAsk = (id: string, chat_id: string, project_id: string, kind: string, title: string, text: string, rank: number, age_ms: number) =>
  ({ id: `${chat_id}/${id}`, chat_id, project_id, kind, title, text, age_ms, rank, topic: id, at_ms: NOW - age_ms, writer: chat_id, source: { source: kind === "draft" ? "draft" : "card", id }, rank_reason: "ask", focus: null });
const JARVIS_QUEUE = {
  items: [
    jvAsk("q1", "cc3", "p-cc", "question", "Which look for the Projects card?", "P1 seven slots, P2 status circles or P3 work bars", 1, 4 * MIN),
    jvAsk("q2", "rg1", "p-rodge", "permission", "Run the triage import?", "It writes 14 mail ids to the vault", 2, 9 * MIN),
    jvAsk("q3", "cc", "p-cc", "draft", "Reply to Airion", "Draft is ready, one line about the release", 3, 35 * MIN),
    jvAsk("q4", "st1", "p-site", "stuck", "Build stopped", "The landing page build hit a missing font", 4, 2 * 60 * MIN),
    // Jarvis's own ask is already a card of its own Feed: the queue's copy is not drawn twice.
    jvAsk("q5", JV_ID, "p-jv", "question", "Jarvis asks itself", "Never a second card", 5, 3 * MIN),
  ],
};
/** Jarvis's own news, newer than every ask: the asks still sort above it. */
const JARVIS_HISTORY = [
  user("run the nightly todos", NOW - 2 * MIN),
  ...tool(SEND, { kind: "report", verdict: "Nightly todos ran", tone: "good", text: "Six todos closed, two left for the morning." }, NOW - MIN, "jv-r1"),
  ...tool(STATUS, { status: "done" }, NOW - MIN + 1000, "jv-r1s"),
];

/** Five more projects, one running main chat each: with them the desktop list holds nine rows and scrolls in the card. */
const JARVIS_MORE_ROWS = ["alpha", "bravo", "charlie", "delta", "echo"].map((n, i) =>
  jvChat(n, n, 920 + i, `C:/Projects/${n}`, `p-${n}`, { ...jvWorking }));

/** Each project's dashboard snapshot, by folder (the desktop row's git and todos chips read it): Conductor has 11
 *  commits to push and 43 todos, Sir site no upstream and no todos, rodge 3 to push and 1 to pull, Recorder is level
 *  with its upstream (no git chip) and has 11 todos. */
const jvShip = (cwd: string, branch: string, ahead: number, behind: number, has_upstream: boolean, recent_commits: unknown[] = []) =>
  ({ cwd, name: cwd.split("/").pop(), branch, ahead, behind, has_upstream, dirty_count: 0, recent_commits });
/** `n` days ending at the scenes' fixed day, with a backlog that grows and drains, so a project's Todos chart has a shape. */
const jvDays = (n: number) => Array.from({ length: n }, (_, i) => {
  const d = new Date(NOW - (n - 1 - i) * 86_400_000);
  // The last day is the figure the project's chips read (43), so the chart's end label agrees with the card's count.
  const open = i === n - 1 ? 43 : 30 + Math.round(12 * Math.sin(i / 3) + i * 0.2);
  return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`, created: 1 + (i % 3), done: i % 2 + (i % 5 === 0 ? 2 : 0), open };
});
/** Conductor's chat-made cards (the project page's Chat-made cards card): a list with a headline and a run button, an html card, one
 *  past its refresh interval (the page re-runs it, answered by `dashboard_card_refresh` in the spec), and one switched off (never drawn). */
const jvCardConfig = (id: string, title: string, display: unknown, over: Record<string, unknown> = {}) => ({
  id, title, display, enabled: true, refresh_secs: null, action: null, scope: { kind: "project", id: CC },
  source: { kind: "http", method: "GET", url: "https://example.test/card", headers: {}, body: null }, ...over,
});
const jvCardResult = (agoMs: number, over: Record<string, unknown> = {}) => ({
  fetched_at_ms: NOW - agoMs, error: null, stats: [], rows: [], headline: null, headline_tone: null, progress: null, segments: null, ...over,
});
const JARVIS_CC_CARDS = [
  { config: jvCardConfig("c-sc", "Shortcut stories", { kind: "list", items_path: "s", label_path: "n", value_path: "v", link_path: null, limit: 5 }, { action: { label: "Run /shortcut-priorities", command: "/shortcut-priorities" } }),
    result: jvCardResult(6 * MIN, { headline: "12 updates since the last run", rows: [
      { label: "sc-4821 Retry failed ACH payouts", value: "In progress", link: null },
      { label: "sc-4810 Loan export as CSV", value: "Review", link: null },
      { label: "sc-4807 Rate-limit the quote endpoint", value: "Ready", link: null },
    ] }) },
  { config: jvCardConfig("c-rel", "Release countdown", { kind: "html", template: `<div id="r" style="font-size:26px;font-weight:600;padding:4px 0"></div><script>document.getElementById("r").textContent=window.CARD_DATA.days+" days to release"</script>` }),
    result: jvCardResult(3 * MIN, { data: { days: 3 } }) },
  { config: jvCardConfig("c-ci", "CI watch", { kind: "stats", items: [{ label: "Last run", path: "run", format: "text" }] }),
    result: jvCardResult(3 * 3_600_000, { stats: [{ label: "Last run", value: "failed 3h ago" }] }) },
  { config: jvCardConfig("c-off", "Switched off", { kind: "stats", items: [] }, { enabled: false }), result: jvCardResult(MIN, { stats: [{ label: "x", value: "y" }] }) },
];
const jvSnap = (ship: ReturnType<typeof jvShip>, open_now: number, claimed_now: number, days: unknown[] = [], cards: unknown[] = [], lists: Record<string, unknown> = {}) =>
  ({ ship: [ship], todo_stats: { days, open_now, claimed_now }, cards, ...lists });
/** Conductor's page lists (the Due, Next up and Running cards): two todos due today, one due on the 3rd day and one missed, a
 *  plan, two scheduled prompts and the dev server. Every other project has none, so its page draws none of the three. */
const jvDueDay = (offset: number, ids: string[]) => ({ date: new Date(NOW + offset * 86_400_000).toISOString().slice(0, 10), count: ids.length, ids: ids.map((id) => ({ id, repo_cwd: CC })) });
const JARVIS_CC_LISTS = {
  due: { days: [jvDueDay(0, ["pc-2101", "pc-2102"]), jvDueDay(1, []), jvDueDay(2, ["pc-2103"]), jvDueDay(3, []), jvDueDay(4, [])], missed_ids: [{ id: "pc-2000", repo_cwd: CC }] },
  plan: [
    { id: "pc-2099", text: "Place the old project stats cards on the merged project page. The long prose follows.", section: "Priorities", priority: true, repo_cwd: CC },
    { id: "pc-2113", text: "Project-page cards chosen by the AI", section: "Priorities", priority: false, repo_cwd: CC },
    { id: null, text: "Release 0.2.189", section: "Later", priority: false, repo_cwd: CC },
  ],
  scheduled: [{ id: "sc1", label: "/loop-todos cycle", fire_at_ms: NOW + 5 * 3_600_000, repo_cwd: CC }],
  servers: [{ name: "vite dev server", port: 1420, repo_cwd: CC }, { name: "daemon", port: 27183, repo_cwd: CC }],
};
const JARVIS_SNAPSHOTS: Record<string, unknown> = {
  [CC]: jvSnap(jvShip(CC, "master", 11, 0, true, [{ short_sha: "69cf976", message: "FEAT: Jarvis's answer about a project wears its face", timestamp_ms: NOW - 38 * MIN, pushed: false }]), 43, 4, jvDays(45), JARVIS_CC_CARDS, JARVIS_CC_LISTS),
  [SITE]: jvSnap(jvShip(SITE, "main", 0, 0, false), 0, 0),
  [RODGE]: jvSnap(jvShip(RODGE, "develop", 3, 1, true), 25, 0),
  [REC]: jvSnap(jvShip(REC, "main", 0, 0, true), 11, 0),
  ...Object.fromEntries(JARVIS_MORE_ROWS.map((r) => [String(r.cwd), jvSnap(jvShip(String(r.cwd), "main", 2, 0, true), 3, 0)])),
};
const jvTodo = (id: string, title: string, mins: number, claimed = false) =>
  ({ name: `${id}.md`, path: `${id}.md`, id, title, summary: null, origin: "ai", todo_type: null, worth: null, complexity: null, due: null, needs_input: false, claimed, group: null, plan_index: null, mtime_ms: NOW - mins * MIN });
const JARVIS_BACKLOG = {
  groups: [],
  todos: [
    jvTodo("pc-2101", "Spoken asks leftovers: a global Stop key", 30, true),
    jvTodo("pc-2102", "Phone never blank on a cold start", 90),
    jvTodo("pc-2103", "Settings full-screen build", 10),
    jvTodo("pc-2104", "Release report groups rejected sends", 300),
    jvTodo("pc-2105", "Worktree disk use shrinks", 200),
    jvTodo("pc-2106", "Voice triage reads the vault", 400),
    // The rest of Conductor's 43 open todos (4 claimed), older than the ones above, so the panel's figures agree with its chip.
    ...Array.from({ length: 37 }, (_, i) => jvTodo(`pc-${2000 + i}`, `Older todo ${i + 1}`, 600 + i * 30, i < 3)),
  ],
};
const jvCommit = (short_sha: string, message: string, mins: number, pushed: boolean) =>
  ({ short_sha, message, pushed, timestamp: Math.floor((NOW - mins * MIN) / 1000) });
const JARVIS_COMMITS = {
  entries: [
    jvCommit("69cf976", "REFACTOR: the Google chat core reads one config", 38, false),
    jvCommit("6ba56a1", "FIX: the todo exclude check runs outside the cache lock", 38, false),
    jvCommit("68ca2d6", "REFACTOR: find_todo_file returns a typed error", 40, false),
    jvCommit("5fabc42", "FEAT: a rodge draft card", 55, true),
  ],
  has_more: false,
  has_upstream: true,
};

/** Answers the reads that depend on their argument (the mock map answers per command only): each project's own
 *  snapshot. Installed before the mock, so the first draw already reads it. */
async function installJarvisFacts(page: Page, snapshots: Record<string, unknown>, icons: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript(([snaps, faces]) => {
    type Core = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
    let inner: { core: Core } | undefined;
    Object.defineProperty(window, "__TAURI__", {
      configurable: true,
      get: () => inner,
      set(v: { core: Core }) {
        const orig = v.core.invoke;
        v.core.invoke = (cmd, args) => {
          // A project's icon by its folder, when the caller gave one.
          if (cmd === "get_project_icon" && String(args?.root ?? "") in faces) return Promise.resolve(faces[String(args?.root)]);
          if (cmd !== "dashboard_snapshot") return orig(cmd, args);
          const id = String((args?.target as { id?: string } | undefined)?.id ?? "");
          return Promise.resolve(snaps[id] ?? null);
        };
        inner = v;
      },
    });
  }, [snapshots, icons] as const);
}

const svgIcon = (body: string) => ({ mime: "image/svg+xml", base64: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">${body}</svg>`).toString("base64") });
/** One icon of each shape a project ships: Conductor's own sparse mark (this repo's app icon), a full-bleed square
 *  (Sir site), a squircle with transparent margins (rodge). Recorder has none, so it keeps its monogram. */
const JARVIS_ICONS: Record<string, unknown> = {
  [CC]: { mime: "image/png", base64: readFileSync(join(process.cwd(), "src-tauri/icons/128x128.png")).toString("base64") },
  [SITE]: svgIcon(`<rect width="64" height="64" fill="#0a84ff"/><circle cx="32" cy="32" r="14" fill="#fff"/>`),
  [RODGE]: svgIcon(`<rect x="8" y="8" width="48" height="48" rx="12" fill="#f9a8d4"/><circle cx="32" cy="32" r="9" fill="#fff"/>`),
};

/** Also the opener of jarvis-screen.view.spec.ts and jarvis-feed-faces.view.spec.ts, so the specs and the scene read
 *  one fixture. `more` adds five projects (nine in all); `facts: false` leaves every snapshot unanswered, so the rows'
 *  chips keep shimmering. `invoke` adds to it; `inChats` opens the desktop's Jarvis in the Chats view (where a click can
 *  open another chat) instead of its own window; `beforeOpen` runs after the mount and before Jarvis opens (a delayed read). */
export async function openJarvis(page: Page, viewport: Viewport, o: {
  settings?: Record<string, unknown>; more?: boolean; facts?: boolean; invoke?: InvokeMap; inChats?: boolean; beforeOpen?: (page: Page) => Promise<void>;
  /** The projects answer `get_project_icon` with JARVIS_ICONS (desktop, with facts) instead of having none. */
  icons?: boolean;
}): Promise<void> {
  const rows = o.more ? [...JARVIS_ROWS, ...JARVIS_MORE_ROWS] : JARVIS_ROWS;
  const invoke: InvokeMap = {
    ...FEED_INVOKE, get_settings: { theme: "void", chatView: "dashboard", ...o.settings },
    list_instances: rows, get_active_sessions: rows, list_subchats_on: ["cc", "site", "rodge", "rec"], list_session_characters: {},
    get_project_icon: null, get_project_tech: null, list_subchat_cards: [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] },
    load_history_page: pageOf(JARVIS_HISTORY), attention_queue: JARVIS_QUEUE, ensure_jarvis_session: { session_id: JV_ID },
    list_ai_backlog: JARVIS_BACKLOG, get_commit_history: JARVIS_COMMITS,
    ...o.invoke,
  };
  // The phone mounts with no `__TAURI__` at all (and reads no snapshot), so the trap is the desktop's alone.
  if (viewport !== "phone" && o.facts !== false) await installJarvisFacts(page, JARVIS_SNAPSHOTS, o.icons ? JARVIS_ICONS : {});
  else if (viewport !== "phone") await page.addInitScript(() => {
    // Snapshots that never answer: the chips' figures have not landed.
    let inner: { core: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } } | undefined;
    Object.defineProperty(window, "__TAURI__", {
      configurable: true,
      get: () => inner,
      set(v: NonNullable<typeof inner>) {
        const orig = v.core.invoke;
        v.core.invoke = (cmd, args) => (cmd === "dashboard_snapshot" ? new Promise(() => {}) : orig(cmd, args));
        inner = v;
      },
    });
  });
  await page.setViewportSize(VIEWPORTS[viewport]);
  if (viewport === "phone") {
    await mountViewPhone(page, { view: "sessions", invoke: { ...invoke, answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: {}, recaps: [] }, feed_mark: { dismissed: {}, restored: {} }, feed_context: { started_by: null, earlier: [], has_more: false } } });
    await o.beforeOpen?.(page);
    // Jarvis has no row in the chat list: the sidemenu's entry opens it (open-jarvis.ts), which the phone does by id.
    await page.evaluate(async () => { await (await import("/views/sessions/open-jarvis.ts")).openJarvis(); });
  } else if (o.inChats) {
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
    await o.beforeOpen?.(page);
    await installFeedMarks(page, { dismissed: {} });
    await openChat(page, JV_ID);
  } else {
    // The desktop reaches it in its own window.
    await mountView(page, { view: `detached?session=${JV_ID}`, chatView: "dashboard", invoke });
    await o.beforeOpen?.(page);
    await installFeedMarks(page, { dismissed: {} });
  }
  // The phone's cards sit on two swipe pages: the Feed (left) and Progress (right), which holds the Projects card.
  if (viewport === "phone") await page.locator('.cdp-tab[data-page="1"]').tap();
  await page.locator("#session-pane .jv-projects").first().waitFor();
  // The project icons load their logos after the draw.
  await page.waitForTimeout(700);
}

/** The desktop Chats window (`?chatswindow=1`) booting against Jarvis's fixture, so main.ts's real boot drains
 *  run; `pending` answers them (take_pending_chat_open, take_pending_new_chat, take_pending_nav). */
export async function bootChatsWindow(page: Page, pending: InvokeMap = {}): Promise<void> {
  const invoke: InvokeMap = {
    ...FEED_INVOKE, get_settings: { theme: "void", chatView: "dashboard" },
    list_instances: JARVIS_ROWS, get_active_sessions: JARVIS_ROWS, list_subchats_on: ["cc", "site", "rodge", "rec"], list_session_characters: {},
    get_project_icon: null, get_project_tech: null, list_subchat_cards: [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] },
    load_history_page: pageOf([]), attention_queue: JARVIS_QUEUE, ensure_jarvis_session: { session_id: JV_ID },
    answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: {}, recaps: [] },
    feed_mark: { dismissed: {}, restored: {} }, feed_context: { started_by: null, earlier: [], has_more: false },
    take_pending_chat_open: null, take_pending_new_chat: null, take_pending_nav: null,
    ...pending,
  };
  await page.setViewportSize(VIEWPORTS.desktop);
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
  // The mock is an init script, so it survives this second load; the query is what makes main.ts boot as the Chats window.
  const url = new URL(page.url());
  url.search = "?chatswindow=1";
  await page.goto(url.toString());
}

const jvState = (description: string, o: Parameters<typeof openJarvis>[2], after?: (page: Page, viewport: Viewport) => Promise<void>, viewports: Viewport[] = ["phone", "desktop"]): SceneState => ({
  description,
  viewports,
  async run(page, viewport) {
    await openJarvis(page, viewport, o);
    if (after) await after(page, viewport);
    return { crop: page.locator("#session-pane .cdash").first() };
  },
});

/** The desktop Projects card with its panel beside it: the crop is the whole pane, so the panel is in the picture. */
const jvPanel = (description: string, open: (page: Page) => Promise<void>): SceneState => ({
  description,
  viewports: ["desktop"],
  async run(page, viewport) {
    await openJarvis(page, viewport, {});
    await open(page);
    await page.locator(".jpc-pop").first().waitFor();
    await page.waitForTimeout(400);
    return { crop: page.locator("#session-pane").first() };
  },
});

const JARVIS: Scene = {
  name: "jarvis",
  description: "The Jarvis chat's screen: every project's asks in its Feed above the news, and the Projects card (round 8 rows on the desktop, P1 slots on the phone)",
  states: {
    "a-rest": jvState("The Projects card at rest: desktop rows of face, git chip and counts chip; the phone's P1 rows of seven chat slots", {}),
    "a-hover-todos": jvState("Pointer on Conductor's row: its todos chip fades in beside the git chip, nothing moves", {}, async (page) => {
      await page.locator("#session-pane .jpc-row").first().hover({ position: { x: 200, y: 10 } });
      await page.waitForTimeout(300);
    }, ["desktop"]),
    "a-icons": jvState("Each shape of project icon (a sparse mark, a full-bleed square, a squircle with margins, a monogram) as one tile size", { icons: true }, async (page) => {
      await page.waitForTimeout(600);
    }, ["desktop"]),
    "a-loading": jvState("Figures not landed yet: each row's chips shimmer in a chip's size", { facts: false }, undefined, ["desktop"]),
    "a-nine": jvState("Nine projects: the list scrolls inside the card past eight rows", { more: true }, undefined, ["desktop"]),
    "a-row-open": jvPanel("Conductor's row clicked: its own Plan list beside the card", async (page) => {
      await page.locator("#session-pane .jpc-row").first().click({ position: { x: 200, y: 10 } });
    }),
    "a-git": jvPanel("Conductor's git chip clicked: the branch's commits beside the card", async (page) => {
      await page.locator('#session-pane .jpc-row').first().locator('.jpc-chip[data-pop="git"]').click();
    }),
    "a-todos": jvPanel("Conductor's todos chip clicked: its open todos beside the card", async (page) => {
      await page.locator("#session-pane .jpc-row").first().hover();
      await page.locator('#session-pane .jpc-row').first().locator('.jpc-chip[data-pop="todos"]').click();
    }),
    "a-p1-open": jvState("Phone P1 with Conductor's line opened by a tap: every chat listed underneath", {}, async (page, viewport) => {
      await press(viewport, page.locator('#session-pane .jv-ic[data-act="jv-open"]').first());
      await page.waitForTimeout(400);
    }, ["phone"]),
    feed: {
      description: "The Feed: another project's question, permission, draft and stuck chat as cards, above Jarvis's own newer report",
      viewports: ["desktop"],
      async run(page, viewport) {
        await openJarvis(page, viewport, {});
        await page.locator('#session-pane [data-fd-item="ask:cc3/q1"]').waitFor();
        return { crop: page.locator('#session-pane [data-zone="feed"]').first() };
      },
    },
  },
};

export const SCENES: Record<string, Scene> = { jarvis: JARVIS, "jarvis-home": JARVIS_HOME, "plan-card": PLAN_CARD, narrow: NARROW, feed: FEED, "feed-jobs": FEED_JOBS, "feed-kinds": FEED_KINDS_SCENE, "settings-feed": SETTINGS_FEED, "status-icon": STATUS_ICON };

export function sceneFor(target: string): Scene {
  return SCENES[target] ?? viewScene(target);
}
