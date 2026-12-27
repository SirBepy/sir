// asserts: docs/design/jarvis-home/README.md
// Reviewed 2026-12-26 (Jarvis home R2: openJarvis selects Jarvis in Chats on desktop too, session-controls gains hasQueuedOpen, the phone boot lands on Jarvis and stands down when openChatById takes the pane): the pictures it draws are unchanged; skipped without JH_SHOTS, not rerun so the committed PNGs stay.
// Design pictures for docs/design/jarvis-home/ (Jarvis as home, one layout with two scopes, asks inside the Feed, the
// usage spot). Not a test: skipped unless JH_SHOTS is set, so `pnpm run test:view` lists it as skipped. Run it with
//   $env:JH_SHOTS=1; pnpm exec playwright test e2e/view-harness/design-jarvis-home.view.spec.ts --workers=1
// It mounts the real Jarvis chat, a real main chat and one of its subs through the view harness (mountView,
// mountViewPhone), lets the
// real Feed, Projects card, Plan card, status bar and usage dials draw from fixtures, then applies the design's changes
// on top of that real DOM (the Needs you card, chat heads, Dashboard and Chats removed, a project face leading each Feed
// card, the Usage card, a project's back arrow, the loading skeletons). Every PNG is written into docs/design/jarvis-home/.
import { test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, type InvokeMap, chatsLoaded } from "./harness";

test.skip(!process.env["JH_SHOTS"], "design pictures only: set JH_SHOTS=1");

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/design/jarvis-home");
const shot = async (page: Page, name: string) => {
  // The composer redraws its placeholder on its own; Jarvis's wording is set again right before each picture.
  await page.evaluate(() => {
    const ta = document.querySelector<HTMLTextAreaElement>("body.jh-all #session-pane .composer-textarea");
    if (ta) ta.placeholder = "Tell Jarvis what to do, any project";
  });
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};

const NOW = Date.now();
const MIN = 60_000;
const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, at: number, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });
const turn = (input: Record<string, unknown>, minAgo: number) => [...tool(SEND, input, NOW - minAgo * MIN), ...tool(STATUS, { status: "done" }, NOW - minAgo * MIN + 1000)];
const pageOf = (events: unknown[]) => ({ events, oldest_seq: 0, newest_seq: events.length, has_more: false });
const MARKS = { read: {}, threads: {}, questions: [], dismissed: {}, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: {}, recaps: [] };

// ---- projects and chats (the same four projects the jarvis visual-review scene draws) ------------------------------
const JV_ID = "jarvis";
const chat = (id: string, name: string, pid: number, cwd: string, project_id: string, over: Record<string, unknown> = {}) =>
  sessionInstance({ session_id: id, name, pid, cwd, project_id, busy: false, awaiting: null, ...over } as never);
const sub = (main: string, id: string, name: string, pid: number, cwd: string, project_id: string, over: Record<string, unknown> = {}) =>
  chat(id, name, pid, cwd, project_id, { subchat_of: main, ...over });
const working = { busy: true, started_at: new Date(NOW - 20 * MIN).toISOString() };
const asking = { awaiting: "question" };
const queued = { progress: { plan: null, state_since: null, waiting_for: "Conductor build", waits_on: [] } };
const CC = "C:/Projects/conductor";
const SITE = "C:/Projects/sir-site";
const RODGE = "C:/Projects/rodge";
const REC = "C:/Projects/recorder";
const ROWS = [
  chat(JV_ID, "Jarvis", 900, "C:/Projects/jarvis", "p-jv", { jarvis: true }),
  chat("cc", "Conductor", 901, CC, "p-cc", working),
  sub("cc", "cc1", "Feed asks build", 902, CC, "p-cc", working),
  sub("cc", "cc2", "Usage card build", 903, CC, "p-cc", working),
  sub("cc", "cc3", "Projects card revamp design", 904, CC, "p-cc", { ...asking, started_at: new Date(NOW - 12 * MIN).toISOString() }),
  sub("cc", "cc4", "Release gate", 905, CC, "p-cc", queued),
  chat("site", "Sir site", 911, SITE, "p-site", working),
  sub("site", "st1", "Landing page build", 912, SITE, "p-site", queued),
  chat("rodge", "rodge", 914, RODGE, "p-rodge", working),
  sub("rodge", "rg1", "Triage import", 915, RODGE, "p-rodge", asking),
  chat("rec", "Recorder", 916, REC, "p-rec", working),
];

// ---- Jarvis's Feed: what every project sent, asks and news in one list --------------------------------------------
// Each card's project, by its verdict: the design leads every card with that project's face (name on hover).
const PROJECT_OF: Record<string, string> = {
  "Release 0.2.184 now?": CC,
  "Run the triage import?": RODGE,
  "Build stopped on a font": SITE,
  "Plug in the test phone": REC,
  "Yes, per project": SITE,
  "Codex live proof passed": CC,
};
const JARVIS_HISTORY = [
  user("is the board id stored per project?", NOW - 95 * MIN),
  ...turn({ kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own **board id**." }, 90),
  ...turn({ kind: "report", verdict: "Codex live proof passed", tone: "good", text: "Main chat, usage and resume work on a real ChatGPT account." }, 60),
  ...turn({ kind: "do_this", verdict: "Plug in the test phone", text: "The soak run needs the Redmi on USB with Wi-Fi off." }, 20),
  ...turn({ kind: "blocker", verdict: "Build stopped on a font", tone: "bad", text: "The landing page build cannot find Inter 700." }, 9),
];
// One project's main chat (Conductor) in the one-project scope: only its own cards.
const PROJECT_HISTORY = [
  user("is the Codex resume fix in?", NOW - 80 * MIN),
  ...turn({ kind: "answer", verdict: "Yes, merged this morning", text: "Resume after a restart keeps the thread id." }, 75),
  ...turn({ kind: "report", verdict: "Codex live proof passed", tone: "good", text: "Main chat, usage and resume work on a real ChatGPT account." }, 60),
  ...turn({ kind: "do_this", verdict: "Approve the release notes", text: "Two lines in What's new need your wording." }, 15),
];
// A sub of Conductor (Feed asks build) in the sub scope: its own news only.
const SUB_HISTORY = [
  user("draw each Feed card with its project's face", NOW - 40 * MIN),
  ...turn({ kind: "answer", verdict: "Faces come from the Projects card", text: "The same squircle, the name on hover." }, 35),
  ...turn({ kind: "report", verdict: "Feed asks drawn, tests green", tone: "good", text: "Tiny yes/no asks sort above the news." }, 12),
];
const tiny = (id: string, session_id: string, question: string) =>
  ({ id, event: "question-requested", ts: 0, payload: { session_id, tiny: true, kind: "yes_no", questions: [{ question }] } });

// ---- usage: two Claude subscriptions and a Google one (the agreed gemini-usage B grouping) -------------------------
const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
const ACCOUNTS = [
  { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" },
  { ...base, id: "acc-work", label: "work", colour: "#f59e0b", icon: "briefcase", kind: "subscription" },
  { ...base, id: "acc-google", label: "Google", colour: "#4285f4", icon: "user", kind: "harness",
    harness: { provider: "google", models: [{ id: "m", label: "M", efforts: ["low"] }], default_model: "m", tier: "t" } },
];
const inHours = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
const snap = (five: number, seven: number, fiveIn: number, sevenIn: number) => ({
  captured_at: new Date(NOW).toISOString(),
  five_hour: { utilization: five, resets_at: inHours(fiveIn) },
  seven_day: { utilization: seven, resets_at: inHours(sevenIn) },
});
const win = (group: string, label: string, used: number, resets: string | null) => ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group });
const PROVIDER_USAGE = {
  usage: { "acc-google": { account_id: "acc-google", fetched_at: new Date(NOW).toISOString(), balances: [], spend: null, available: null, error: null, source: "antigravity",
    windows: [win("Gemini Models", "5h limit", 4.5, inHours(4.4)), win("Gemini Models", "Weekly limit", 21.4, inHours(102.6))] } },
  tokens: {}, plan_usage: {},
};
const USAGE_INVOKE: InvokeMap = {
  list_accounts: ACCOUNTS,
  get_usage_map: { "acc-personal": snap(38, 15, 2.2, 114), "acc-work": snap(71, 48, 0.8, 64) },
  get_provider_usage: PROVIDER_USAGE, get_auth_state_map: {},
};

type Viewport = "phone" | "desktop";
const VIEWPORTS = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

function jarvisInvoke(history: unknown[], prompts: unknown[]): InvokeMap {
  return {
    ...SESSIONS_BASE_INVOKE, ...USAGE_INVOKE,
    get_settings: { theme: "void", chatView: "dashboard", jarvisView: "a", jarvisProjectsLook: "p1" },
    list_instances: ROWS, get_active_sessions: ROWS, list_subchats_on: ["cc", "site", "rodge", "rec"], list_session_characters: {},
    get_project_icon: null, get_project_tech: null, list_subchat_cards: [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] },
    load_history_page: pageOf(history), attention_queue: { items: [] }, ensure_jarvis_session: { session_id: JV_ID },
    list_pending_prompts: prompts, respond_tiny_question: { ok: true, delivered: true },
  };
}

type Scope = "all" | "project" | "sub";

/** Opens Jarvis (all projects), Conductor's main chat (one project) or one of its subs on its dashboard, through the
 *  real app. */
async function openScope(page: Page, viewport: Viewport, scope: Scope): Promise<void> {
  await page.setViewportSize(VIEWPORTS[viewport]);
  const id = scope === "all" ? JV_ID : scope === "project" ? "cc" : "cc1";
  const invoke = scope === "all"
    ? jarvisInvoke(JARVIS_HISTORY, [tiny("tiny-1", JV_ID, "Release 0.2.184 now?"), tiny("tiny-2", JV_ID, "Run the triage import?")])
    : scope === "project" ? jarvisInvoke(PROJECT_HISTORY, [tiny("tiny-1", "cc", "Release 0.2.184 now?")])
    : jarvisInvoke(SUB_HISTORY, []);
  if (viewport === "phone") {
    await mountViewPhone(page, { view: "sessions", invoke: { ...invoke, answers_state: MARKS, feed_mark: { dismissed: {}, restored: {} }, feed_context: { started_by: null, earlier: [], has_more: false } } });
    if (scope === "all") await page.evaluate(async () => { await (await import("/views/sessions/open-jarvis.ts")).openJarvis(); });
    else {
      // The chat list must have loaded, or the open is dropped.
      await chatsLoaded(page);
      await page.evaluate(async (sid) => { (await import("/views/sessions/session-controls.ts")).openChatById(sid); }, id);
    }
  } else {
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
    await installFeedMarks(page, { dismissed: {} });
    await page.evaluate(async (sid) => { (await import("/views/sessions/session-controls.ts")).openChatById(sid); }, id);
  }
  // A phone reads a sub as its messages, not a dashboard.
  if (viewport === "phone" && scope === "sub") await page.locator("#session-pane .session-header .title").first().waitFor();
  else await page.locator("#session-pane .cdash-feed .fd-row[data-fd-key]").first().waitFor();
  // The project faces and the account dials load after the first draw.
  await page.waitForTimeout(1200);
}

// The design's additions, styled with the app's own tokens. Sizes copy the Projects card's face and the tray's dials.
const DESIGN_CSS = `
body.jh-all [data-zone="plan"], body.jh-all [data-zone="jarvisNeeds"], body.jh-all .cdp-empty { display: none !important; }
.fd-item.jh-has-face { display: flex; gap: 10px; align-items: flex-start; }
.fd-item.jh-has-face > .fd-row { flex: 1; min-width: 0; }
.jh-face { --jv-face: 34px; flex: none; margin-top: 9px; cursor: pointer; }
.jh-has-face-in { display: flex; gap: 8px; align-items: center; }
.jh-has-face-in > .jh-face-in { flex: none; cursor: pointer; }
.jh-has-face-in > .fd-body { flex: 1; min-width: 0; }
/* The dev server's TEST BUILD strip covers the header's top line; an installed app has none. */
#test-build-banner { display: none !important; }
.session-header-lead:not(:empty) { display: inline-flex; align-items: center; gap: 2px; flex: none; }
/* With no heads there is no first column to keep clear: the desktop header and chips line up
   with the dashboard's centred grid, the phone's start at the edge. */
.view-sessions .session-header { padding-left: max(16px, calc((100% - 1100px) / 2)); }
.view-sessions .session-statusbar, .view-sessions .session-statusbar-host { padding-left: max(12px, calc((100% - 1100px) / 2)); }
@media (max-width: 768px) {
  .view-sessions .session-header { padding-left: 4px; }
  .view-sessions .session-statusbar, .view-sessions .session-statusbar-host { padding-left: 10px; }
  /* A main chat's one-row phone header (phone-pages.css) kept the same 68px for the folded heads button. */
  .view-sessions .session-pane[data-chat-view="pages"] .session-header { padding-left: 16px; }
  .view-sessions .session-pane[data-chat-view="pages"] .session-header:has(.session-header-lead:not(:empty)) { padding-left: 4px; }
}
.jh-usage { overflow: visible; }
.jh-usage .jh-dials { --oc-pop-headroom: 40px; position: relative; display: flex; justify-content: center; align-items: flex-start; gap: 6px; padding: 2px 0 0; }
.jh-usage .jh-dials .oc-prov { display: flex; flex-direction: column; align-items: center; gap: 2px; }
.jh-usage .jh-dials .oc-prov-cells { display: flex; gap: 6px; }
.jh-usage .jh-dials .oc-prov-rule { width: 1px; align-self: stretch; margin: 6px 10px 18px; background: var(--color-border); }
.jh-usage .oc-reset-pop { top: calc(2px - var(--oc-pop-headroom)); bottom: auto; }
.jh-usage .jh-open { margin-left: auto; }
body.jh-loading .cdash-feed .fd-list:not(.jh-skel-list) { display: none; }
.jh-skel-list { display: flex; flex-direction: column; gap: 8px; }
.jh-skel-face { flex: none; width: 32px; height: 32px; margin-top: 9px; border-radius: 9px; }
.jh-skel-card { flex: 1; height: 64px; border-radius: 10px; }
.jh-skel-dials { display: flex; justify-content: center; gap: 14px; padding: 6px 0 22px; }
.jh-skel-dial { width: 54px; height: 54px; border-radius: 50%; }
.jh-skel-prow { display: flex; align-items: center; gap: 14px; height: 44px; }
.jh-skel-prow .jh-skel-face { margin-top: 0; width: 34px; height: 34px; }
.jh-skel-line { flex: 1; height: 12px; border-radius: 6px; }
.jh-skel-line.is-short { flex: 0 0 42%; margin-left: auto; }
`;

interface DesignOpts { scope: Scope; phone: boolean; loading?: boolean }

/** Applies the design to the real DOM the app drew. */
async function applyDesign(page: Page, o: DesignOpts): Promise<void> {
  await page.evaluate(async ({ o, css, projectOf }) => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    const pane = document.querySelector<HTMLElement>("#session-pane")!;
    const header = pane.querySelector<HTMLElement>(".session-header")!;

    if (o.scope === "all") {
      // Header: "Jarvis" or nothing (Joe, 2026-12-23): the wrong "jarvis" project chip goes.
      header.querySelector(".meta-proj")?.remove();
      // No Plan card on Jarvis; the asks are Feed cards, so there is no Needs you card either. A stylesheet rule, since
      // the dashboard redraws its zones on its own.
      document.body.classList.add("jh-all");
      // Every Feed card is led by its project's face, the one the Projects card draws.
      pane.querySelectorAll<HTMLElement>(".cdash-feed .fd-item").forEach((item) => {
        const verdict = item.querySelector(".fd-verdict")?.textContent?.trim() ?? "";
        const cwd = projectOf[verdict];
        const src = cwd ? document.querySelector<HTMLElement>(`.jv-projects .proj-face[data-proj-face="${cwd}"]`) : null;
        if (!src) return;
        const face = src.cloneNode(true) as HTMLElement;
        const wrap = document.createElement("span");
        wrap.title = src.dataset["projMono"] ?? "";
        wrap.append(face);
        if (o.phone) {
          // A phone has no width for a face column: the face leads the card's second line (its text or its Yes and No),
          // in the Projects card's small face frame, so the title keeps the whole width.
          wrap.className = "jv-face jv-face-sm jh-face-in";
          const second = item.querySelector<HTMLElement>(".fd-row > .fd-mid, .fd-row > .fd-yn");
          if (!second) return;
          second.classList.add("jh-has-face-in");
          second.prepend(wrap);
          return;
        }
        // .jv-face is the Projects card's own face frame (34px, 9px radius, bold monogram), leading the card as the
        // agreed Needs you line did.
        wrap.className = "jv-face jh-face";
        item.classList.add("jh-has-face");
        item.prepend(wrap);
      });
      const ta = pane.querySelector<HTMLTextAreaElement>(".composer-textarea");
      if (ta) ta.placeholder = "Tell Jarvis what to do, any project";
    } else {
      // One project or one of its subs: the same layout, and always one arrow a level up, no breadcrumb (Joe,
      // 2026-12-25). A sub's own arrow back to its main chat already leads its header; a project gets the same one.
      if (o.scope === "project") {
        header.querySelector<HTMLElement>(".session-header-lead")!.insertAdjacentHTML("afterbegin",
          '<button type="button" class="icon-btn sub-back-btn" title="Back to Jarvis" aria-label="Back to Jarvis"><i class="ph ph-arrow-left"></i></button>');
      }
    }
    // Jarvis is the one way in: the app bar names it, not a Chats list.
    const bar = document.querySelector<HTMLElement>(".view-sessions > .view-header h2");
    if (bar) bar.textContent = "Jarvis";

    // Usage: on the desktop the Usage card leads Jarvis's right column, drawn with the tray's own dials (one per
    // subscription, grouped by provider, hover for the figures); on the phone the header's own dial row moves into
    // Jarvis's header (a tap opens the account's real card).
    if (o.scope === "all" && !o.phone) {
      const ud = await import("/shared/usage-dial.ts");
      const ol = await import("/views/overlay/overlay-logic.ts");
      await import("/views/sessions/usage-dials.ts");
      const { api } = await import("/shared/api.ts");
      const settings = (await import("/shared/state.ts")).getSettings();
      const [accounts, usage, prov] = await Promise.all([api.listAccounts(), api.getUsageMap(), api.getProviderUsage()]);
      const claude = ol.buildOverlayRows(accounts, usage).map((r) => ud.cellHtml(r, settings, false, 1.15, false)).join("");
      const gemini = ol.buildOverlayGoogleRows(accounts, prov.usage).map((r) => ud.cellHtml(r, settings, false, 1.15, false, "provider")).join("");
      const dials = ud.providerGroupsHtml([{ name: "Claude", cells: claude }, { name: "Gemini", cells: gemini }], true);
      const right = pane.querySelector<HTMLElement>(".cdash-right")!;
      right.insertAdjacentHTML("afterbegin", `<div class="cdash-slot" data-zone="usage"><section class="cdash-zone cdash-card jh-usage">`
        + `<h4 class="cdash-h"><i class="ph ph-gauge"></i><span class="cdash-h-t">Usage</span>`
        + `<button type="button" class="icon-btn jh-open" title="Usage charts, skills and schedule"><i class="ph ph-chart-line-up"></i></button></h4>`
        + `<div class="jh-dials" data-body="usage">${dials}</div></section></div>`);
      ud.tickOverlayResetPopups(right);
    }
    if (o.scope === "all" && o.phone) {
      const host = document.querySelector<HTMLElement>("#usage-dial-host");
      const trail = header.querySelector<HTMLElement>(".session-header-trail");
      if (host && trail) { host.hidden = false; trail.prepend(host); }
      // The Chats header hides its dial row while a chat is open; on Jarvis's header it stays.
      if (host) host.style.display = "flex";
    }

    if (o.loading) {
      const face = '<span class="jh-skel-face v-skeleton"></span>';
      const list = pane.querySelector<HTMLElement>(".cdash-feed .fd-list");
      // A list of its own beside the Feed's, which is hidden: the Feed keeps drawing into its own list on its own.
      document.body.classList.add("jh-loading");
      if (list) list.insertAdjacentHTML("beforebegin", `<div class="fd-list jh-skel-list">${Array.from({ length: 4 }, () => `<div class="fd-item jh-has-face">${o.scope === "all" && !o.phone ? face : ""}<div class="jh-skel-card v-skeleton"></div></div>`).join("")}</div>`);
      const dials = pane.querySelector<HTMLElement>('[data-body="usage"]');
      if (dials) dials.outerHTML = `<div class="jh-skel-dials">${Array.from({ length: 3 }, () => '<span class="jh-skel-dial v-skeleton"></span>').join("")}</div>`;
      const projects = pane.querySelector<HTMLElement>(".jv-list");
      if (projects) projects.innerHTML = Array.from({ length: 4 }, () => `<div class="jh-skel-prow">${face}<span class="jh-skel-line is-short v-skeleton"></span></div>`).join("");
      const dialRow = header.querySelector<HTMLElement>("#usage-dial-host");
      if (dialRow) dialRow.innerHTML = Array.from({ length: 3 }, () => '<span class="jh-skel-dial v-skeleton" style="flex:none;align-self:center;width:30px;height:30px"></span>').join("");
    }
  }, { o, css: DESIGN_CSS, projectOf: PROJECT_OF });
  await page.waitForTimeout(500);
}

const phonePage = async (page: Page, tab: 0 | 1) => {
  await page.locator(`.cdp-tab[data-page="${tab}"]`).tap();
  await page.waitForTimeout(500);
};

test.describe("desktop", () => {
  test("all projects (Jarvis home)", async ({ page }) => {
    await openScope(page, "desktop", "all");
    await applyDesign(page, { scope: "all", phone: false });
    await shot(page, "1-desktop-all-projects");
    // The Feed with the asks inside it, close up, a card under the pointer.
    await page.locator("#session-pane .cdash-feed .fd-row").first().hover();
    await page.waitForTimeout(300);
    await page.locator("#session-pane .cdash-feed").screenshot({ path: path.join(OUT, "3-feed-asks-inside.png") });
    // The usage spot, the work account's dial under the pointer.
    await page.mouse.move(5, 5);
    await page.locator('#session-pane .jh-usage .oc-cell[data-acc-id="acc-work"]').hover();
    await page.waitForTimeout(400);
    const box = (await page.locator("#session-pane .cdash-right").boundingBox())!;
    await page.screenshot({ path: path.join(OUT, "4-usage-spot.png"), clip: { x: box.x - 8, y: box.y - 8, width: box.width + 16, height: 330 } });
  });

  test("one project (Conductor)", async ({ page }) => {
    await openScope(page, "desktop", "project");
    await applyDesign(page, { scope: "project", phone: false });
    await shot(page, "2-desktop-one-project");
  });

  test("sub chat (Feed asks build)", async ({ page }) => {
    await openScope(page, "desktop", "sub");
    await applyDesign(page, { scope: "sub", phone: false });
    await shot(page, "11-desktop-sub-chat");
  });

  test("menu", async ({ page }) => {
    await openScope(page, "desktop", "all");
    await applyDesign(page, { scope: "all", phone: false });
    await page.locator("button.burger").first().click();
    // Jarvis is the way into every chat and holds the usage, so Chats and Dashboard leave the menu.
    await page.evaluate(() => { document.querySelector("#sm-home")?.remove(); document.querySelector("#sm-chats")?.remove(); });
    await page.waitForTimeout(400);
    await shot(page, "12-desktop-menu");
  });

  test("loading", async ({ page }) => {
    await openScope(page, "desktop", "all");
    await applyDesign(page, { scope: "all", phone: false, loading: true });
    await shot(page, "5-desktop-loading");
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("all projects", async ({ page }) => {
    await openScope(page, "phone", "all");
    await applyDesign(page, { scope: "all", phone: true });
    await phonePage(page, 0);
    await shot(page, "6-phone-all-projects");
    await phonePage(page, 1);
    await shot(page, "7-phone-progress");
    await phonePage(page, 0);
    await page.locator('#session-pane .session-header .oc-cell[data-acc-id="acc-personal"]').tap();
    await page.waitForTimeout(500);
    await shot(page, "8-phone-usage-tap");
  });

  test("one project", async ({ page }) => {
    await openScope(page, "phone", "project");
    await applyDesign(page, { scope: "project", phone: true });
    await phonePage(page, 0);
    await shot(page, "9-phone-one-project");
  });

  test("sub chat", async ({ page }) => {
    await openScope(page, "phone", "sub");
    await applyDesign(page, { scope: "sub", phone: true });
    await shot(page, "13-phone-sub-chat");
  });

  test("nav bar", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await mountViewPhone(page, { view: "settings", invoke: jarvisInvoke([], []) });
    await page.locator("#phone-nav.is-open").waitFor();
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    // Chats and Dashboard leave the bar; the recorder (the Android app's) stays, so it is shown.
    await page.evaluate(() => {
      document.querySelectorAll('#phone-nav [data-bar="dash"], #phone-nav [data-bar="chats"]').forEach((b) => b.remove());
      const mic = document.querySelector<HTMLButtonElement>('#phone-nav [data-bar="voice"]');
      if (mic) mic.hidden = false;
    });
    await page.waitForTimeout(400);
    await shot(page, "14-phone-nav-bar");
  });

  test("loading", async ({ page }) => {
    await openScope(page, "phone", "all");
    await applyDesign(page, { scope: "all", phone: true, loading: true });
    await phonePage(page, 0);
    await shot(page, "10-phone-loading");
  });
});
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): skipped without JH_SHOTS and not rerun, so the committed agreed PNGs stay; a rerun would now find the built Usage card already leading the right column beside the one it draws.
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
