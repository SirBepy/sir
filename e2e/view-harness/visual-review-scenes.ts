import type { Locator, Page } from "@playwright/test";
import { installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, type InvokeMap } from "./harness";

// Scenes for `pnpm run visual-review` (docs/architecture/visual-review.md). A scene says how to mount one
// surface through the view harness and which named states it can be driven into; the spec
// (visual-review.view.spec.ts) turns every viewport x state into one test that writes labelled PNGs and a manifest.
// To cover a new surface, add a scene here: reuse mountView / mountViewPhone, never a second browser stack.

export type Viewport = "phone" | "desktop";

export const VIEWPORTS: Record<Viewport, { width: number; height: number }> = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 860 },
};

/** What a state hands back to be photographed besides the whole page. */
export interface StateResult {
  /** One element worth a close crop (the card that was swiped, the row that was hovered). */
  crop?: Locator;
  /** Runs after the pictures, e.g. lifts the finger that a mid-swipe state is still holding down. */
  release?: () => Promise<void>;
}

export interface SceneState {
  description: string;
  viewports: Viewport[];
  /** Mounts what the state needs, then drives it. Always starts on a fresh page. */
  run(page: Page, viewport: Viewport): Promise<StateResult | void>;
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

async function openFeedDesktop(page: Page, legacy: boolean): Promise<void> {
  await page.setViewportSize(VIEWPORTS.desktop);
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: legacy ? { ...FEED_INVOKE, answers_state: LEGACY_MARKS } : FEED_INVOKE });
  if (!legacy) await installFeedMarks(page, {});
  await page.locator(`#sessions-list li[data-session-id="${SESSION.session_id}"]`).click();
  await page.locator("#session-pane .cdash .cdash-feed .fd-row[data-fd-key]").first().waitFor();
}

async function openFeedPhone(page: Page, legacy: boolean): Promise<void> {
  await page.setViewportSize(VIEWPORTS.phone);
  // A main chat: the phone draws it as two swipe pages, the Feed on the first of them.
  await mountViewPhone(page, {
    view: "sessions",
    invoke: {
      ...FEED_INVOKE,
      list_instances: [MAIN], get_active_sessions: [MAIN], list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
      answers_state: legacy ? LEGACY_MARKS : { read: {}, threads: {}, questions: [], dismissed: {}, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: {}, recaps: [] },
      feed_context: { started_by: null, earlier: [], has_more: false },
    },
  });
  await page.locator('#sessions-list li[data-session-id="main"]').first().tap();
  await page.locator("#session-pane .cdash-left .fd-row[data-fd-key]").first().waitFor();
}

const open = (page: Page, viewport: Viewport, legacy = false) => (viewport === "phone" ? openFeedPhone(page, legacy) : openFeedDesktop(page, legacy));
const phoneCard = (page: Page, text: string) => page.locator("#session-pane .cdash-left .fd-row", { has: page.locator(".fd-verdict", { hasText: text }) });
const deskCard = (page: Page, text: string) => page.locator("#session-pane .cdash .cdash-feed .fd-row", { has: page.locator(".fd-verdict", { hasText: text }) });

/** Holds a finger mid-swipe on the "Trello is in" card, `dx` px from its 80% (left) or 20% (right) point. */
function swipeState(dir: "left" | "right", released: boolean): SceneState {
  return {
    description: `${released ? "Finger lifted after" : "Finger held in the middle of"} a ${dir} swipe on a card (real touch events)`,
    viewports: ["phone"],
    async run(page, viewport) {
      await open(page, viewport);
      const row = phoneCard(page, "Trello is in");
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      const y = Math.round(box.y + box.height / 2);
      const from = Math.round(box.x + box.width * (dir === "left" ? 0.8 : 0.2));
      const lift = await holdFinger(page, from, from + (dir === "left" ? -90 : 90), y, 12, 30);
      const item = row.locator("xpath=..");
      if (!released) return { crop: item, release: lift };
      await lift();
      await page.waitForTimeout(500);
      return { crop: item };
    },
  };
}

const FEED: Scene = {
  name: "feed",
  description: "The Feed cards of a chat: phone (a main chat, first swipe page) and desktop dashboard",
  states: {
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
    "swipe-left": swipeState("left", false),
    "swipe-right": swipeState("right", false),
    "swipe-left-released": swipeState("left", true),
    "swipe-right-released": swipeState("right", true),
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

export const SCENES: Record<string, Scene> = { feed: FEED };

export function sceneFor(target: string): Scene {
  return SCENES[target] ?? viewScene(target);
}
