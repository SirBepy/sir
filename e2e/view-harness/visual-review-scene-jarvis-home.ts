import type { Locator, Page } from "@playwright/test";
import { delayInvokes, mountViewPhone, openChat, sessionInstance, type InvokeMap } from "./harness";
import { openJarvis, VIEWPORTS, type Scene, type SceneState, type Viewport } from "./visual-review-scenes";

// The `jarvis-home` scene of `pnpm run visual-review` (docs/architecture/visual-review.md): the BUILT app in every state
// of an agreed picture in docs/design/jarvis-home/ (1 to 14) and the Projects card states of
// docs/design/jarvis-projects-card/ round 8 that the `jarvis` scene does not draw. Nothing is injected: each state
// mounts the real Jarvis chat (or a project's or sub's chat) from the `jarvis` scene's fixture, plus usage accounts, so
// an agreed | built pair can be put side by side. State names start with the agreed picture's number.

const NOW = Date.now();
const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
const inHours = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
const snap = (five: number, seven: number, fiveIn: number, sevenIn: number) => ({
  captured_at: new Date(NOW).toISOString(),
  five_hour: { utilization: five, resets_at: inHours(fiveIn) },
  seven_day: { utilization: seven, resets_at: inHours(sevenIn) },
});
const win = (label: string, used: number, resets: string) => ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group: "Gemini Models" });
/** Two Claude subscriptions and a Google one, the accounts the agreed pictures draw. */
const USAGE: InvokeMap = {
  list_accounts: [
    { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" },
    { ...base, id: "acc-work", label: "work", colour: "#f59e0b", icon: "briefcase", kind: "subscription" },
    { ...base, id: "acc-google", label: "Google", colour: "#4285f4", icon: "user", kind: "harness",
      harness: { provider: "google", models: [{ id: "m", label: "M", efforts: ["low"] }], default_model: "m", tier: "t" } },
  ],
  get_usage_map: { "acc-personal": snap(38, 15, 2.2, 114), "acc-work": snap(71, 48, 0.8, 64) },
  get_provider_usage: {
    usage: { "acc-google": { account_id: "acc-google", fetched_at: new Date(NOW).toISOString(), balances: [], spend: null, available: null, error: null, source: "antigravity",
      windows: [win("5h limit", 4.5, inHours(4.4)), win("Weekly limit", 21.4, inHours(102.6))] } },
    tokens: {}, plan_usage: {},
  },
  get_auth_state_map: {},
};

const pane = (page: Page) => page.locator("#session-pane").first();

/** Jarvis with the usage accounts; the desktop opens it in the Chats window, where every chat is reached. The body
 *  class main.ts sets in that window (window-roles.ts) is set by hand, so a chat's strip carries the global rail group
 *  (Jarvis, Schedule, Settings) as it does in the app. */
const open = (page: Page, viewport: Viewport, o: Parameters<typeof openJarvis>[2] = {}) =>
  openJarvis(page, viewport, {
    inChats: true,
    ...o,
    invoke: { ...USAGE, ...o.invoke },
    beforeOpen: async (p) => {
      // After the caller's hook, which may reload the page.
      await o.beforeOpen?.(p);
      if (viewport === "desktop") await p.evaluate(() => document.body.classList.add("chats-window-mode"));
    },
  });

/** The phone's two swipe pages: 0 is the Feed, 1 Progress. */
async function phonePage(page: Page, n: 0 | 1): Promise<void> {
  await page.locator(`.cdp-tab[data-page="${n}"]`).tap();
  await page.waitForTimeout(500);
}

/** From Jarvis into another chat, the way the Projects card's open line does it. */
async function openOther(page: Page, viewport: Viewport, id: string): Promise<void> {
  if (viewport === "phone") await page.evaluate(async (sid) => { (await import("/views/sessions/session-controls.ts")).openChatById(sid); }, id);
  else await openChat(page, id);
  await page.waitForFunction((sid) => document.querySelector("#session-pane")?.getAttribute("data-session-id") === sid
    || document.querySelector(`#session-pane [data-session-id="${sid}"]`) !== null, id, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1200);
}

const state = (description: string, viewports: Viewport[], run: SceneState["run"]): SceneState => ({ description, viewports, run });

/** The desktop Projects card with one row's Plan panel open; rows run Conductor (0), Sir site (1), rodge (2), rec (3). */
async function rowPanel(page: Page, index: number): Promise<Locator> {
  const row = page.locator("#session-pane .jpc-row").nth(index);
  await row.click({ position: { x: 200, y: 10 } });
  const pop = page.locator(".jpc-pop").first();
  await pop.waitFor();
  await page.waitForTimeout(400);
  return pop;
}

const JARVIS_ONLY = [sessionInstance({ session_id: "jarvis", name: "Jarvis", pid: 900, cwd: "C:/Projects/jarvis", project_id: "p-jv", busy: false, awaiting: null, jarvis: true } as never)];

export const JARVIS_HOME: Scene = {
  name: "jarvis-home",
  description: "The built Jarvis home in every state of an agreed picture (docs/design/jarvis-home/ 1 to 14, docs/design/jarvis-projects-card/ round 8)",
  states: {
    "1-all-projects": state("Desktop Jarvis at rest: the Feed with every project's asks, Usage and Projects on the right, the rail", ["desktop"], async (page, vp) => {
      await open(page, vp);
    }),
    "2-one-project": state("Desktop: Conductor's main chat, its own Feed and Plan card, the back arrow to Jarvis", ["desktop"], async (page, vp) => {
      await open(page, vp);
      await openOther(page, vp, "cc");
    }),
    "3-feed-hover": state("Desktop Jarvis's Feed, the first card under the pointer", ["desktop"], async (page, vp) => {
      await open(page, vp);
      await page.locator("#session-pane .cdash-feed .fd-row").first().hover();
      await page.waitForTimeout(300);
      return { crop: page.locator('#session-pane [data-zone="feed"]').first() };
    }),
    "4-usage-hover": state("Desktop Usage card, the work account's dial under the pointer", ["desktop"], async (page, vp) => {
      await open(page, vp);
      const cell = page.locator('#session-pane [data-zone="usage"] .oc-cell[data-acc-id="acc-work"]').first();
      await cell.waitFor();
      await cell.hover();
      await page.waitForTimeout(500);
      return { crop: page.locator("#session-pane .cdash-right").first() };
    }),
    "5-loading": state("Desktop Jarvis before its reads land: Feed skeleton, dial placeholders, shimmering chips", ["desktop"], async (page, vp) => {
      await open(page, vp, { facts: false, beforeOpen: (p) => delayInvokes(p, ["attention_queue", "load_history_page", "list_accounts", "get_usage_map", "get_provider_usage"], 8000) });
    }),
    "6-phone-all": state("Phone Jarvis on its Feed page, the dials in its header", ["phone"], async (page, vp) => {
      await open(page, vp);
      await phonePage(page, 0);
    }),
    "7-phone-progress": state("Phone Jarvis on its Progress page: the Projects card's P1 rows", ["phone"], async (page, vp) => {
      await open(page, vp);
    }),
    "8-phone-usage-tap": state("Phone: a tap on the personal dial opens that account's card", ["phone"], async (page, vp) => {
      await open(page, vp);
      await phonePage(page, 0);
      const dial = page.locator('#session-pane .session-header #usage-dial-host .oc-cell[data-acc-id="acc-personal"]').first();
      await dial.waitFor();
      await dial.tap();
      await page.waitForTimeout(500);
    }),
    "9-phone-one-project": state("Phone: Conductor's main chat on its first page, the back arrow to Jarvis", ["phone"], async (page, vp) => {
      await open(page, vp);
      await openOther(page, vp, "cc");
      await phonePage(page, 0).catch(() => {});
    }),
    "10-phone-loading": state("Phone Jarvis before its reads land: Feed skeleton and the header's dial places", ["phone"], async (page, vp) => {
      await open(page, vp, {
        beforeOpen: async (p) => {
          await p.addInitScript(() => localStorage.removeItem("cc_usage_dials_v1"));
          await p.route("**/api/rpc", async (route) => {
            const method = (route.request().postDataJSON() as { method?: string } | null)?.method ?? "";
            // 5 s, as jarvis-usage.view.spec.ts: a read held much longer fails, and a failed first read hides the dials.
            if (["list_accounts", "get_usage_map", "load_history_page"].includes(method)) await new Promise((r) => setTimeout(r, 5000));
            await route.fallback();
          });
          await p.reload();
        },
      });
      await phonePage(page, 0);
    }),
    "11-sub-chat": state("Desktop: a sub of Conductor, the back arrow to its main chat", ["desktop"], async (page, vp) => {
      await open(page, vp);
      await openOther(page, vp, "cc1");
    }),
    "12-menu": state("Desktop menu: the Chats window's right rail, Jarvis, Schedule and Settings", ["desktop"], async (page, vp) => {
      await open(page, vp);
      return { crop: page.locator(".sp-strip, #app-rail").first() };
    }),
    "13-phone-sub-chat": state("Phone: a sub of Conductor as its messages, the back arrow to its main chat", ["phone"], async (page, vp) => {
      await open(page, vp);
      await openOther(page, vp, "cc1");
    }),
    "14-phone-nav-bar": state("Phone Settings with the bottom bar: recorder, Jarvis, Settings", ["phone"], async (page) => {
      await page.setViewportSize(VIEWPORTS.phone);
      await mountViewPhone(page, { view: "settings", invoke: { ...USAGE, ensure_jarvis_session: { session_id: "jarvis" } } });
      await page.locator("#phone-nav.is-open").waitFor();
      await page.waitForTimeout(400);
      return { crop: page.locator("#phone-nav").first() };
    }),
    "r8-4-row-open-scrolled": state("Projects card: Conductor's Plan panel scrolled down", ["desktop"], async (page, vp) => {
      await open(page, vp);
      const pop = await rowPanel(page, 0);
      await pop.evaluate((el) => { const s = el.querySelector<HTMLElement>(".pf-list") ?? el; s.scrollTop = s.scrollHeight; });
      await page.waitForTimeout(400);
      return { crop: pane(page) };
    }),
    "r8-5-row-open-short": state("Projects card: Sir site's Plan panel, only as tall as its lines", ["desktop"], async (page, vp) => {
      await open(page, vp);
      await rowPanel(page, 1);
      return { crop: pane(page) };
    }),
    "r8-6-row-open-asking": state("Projects card: rodge's Plan panel with its asking chat", ["desktop"], async (page, vp) => {
      await open(page, vp);
      await rowPanel(page, 2);
      return { crop: pane(page) };
    }),
    "r8-10-empty": state("Projects card with no project open: the empty line, after load", ["desktop"], async (page, vp) => {
      await open(page, vp, { invoke: { list_instances: JARVIS_ONLY, get_active_sessions: JARVIS_ONLY, list_subchats_on: [] } });
      return { crop: page.locator("#session-pane .jv-projects").first() };
    }),
  },
};
