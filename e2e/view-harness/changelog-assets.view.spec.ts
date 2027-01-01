// Reviewed 2026-12-30 (a project page narrows the Jarvis window's question cards to the project's own, permission-modal/gating.ts and page-scope.ts): capture-only, nothing this spec asserts changed, not run.
// Reviewed 2026-12-26 (Jarvis home R5a: the Needs you card is gone, so its 0.2.181 capture test was removed, the released picture stays): capture-only, not run.
// Reviewed 2026-12-25 (Settings S2: Accounts is one flat list, Who does what is its own Settings > Models & effort page): the Accounts and Who does what captures now mount those pages; capture-only, the released pictures stay, not run.
// Reviewed 2026-12-20 (entries.ts comment about the picture and no-picture sections): capture-only, nothing this spec asserts changed, not run.
// Reviewed 2026-12-20 (0.2.176 entry gained the Feed draft tabs card): its capture test was added and run alone (-g 0.2.176).
// Reviewed 2026-12-18 (0.2.174 entry): its capture tests were added and run alone (-g 0.2.174).
// Reviewed 2026-12-14 (the 0.2.171 entry is regrouped into themed cards with detail lists and the What's new view got a version list instead of chips): capture-only, its pictures are unchanged and its one What's new click case predates 0.2.163, so not run.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (0.2.170 entry): its capture tests were added and run alone (-g 0.2.170).
// Reviewed 2026-12-08 (the Recap window is gone: its 0.2.169 capture test was removed, the released picture stays): not run, capture-only.
// Reviewed 2026-12-07 (toasts and the missed panel moved to the top right, each with a close x): nothing this spec asserts changed.
// Reviewed 2026-12-07 (0.2.169 entry): its capture tests were added and run alone (-g 0.2.169).
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (0.2.168 entry gained the resolved-message card): its capture test was added and run alone.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): capture-only (CC_CHANGELOG_SHOTS) and not run, because it rewrites the pictures of past releases.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// A right-click on the enlarged picture opens the shared image menu (src/shared/image-menu).
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-01 (pc-1865: schedule items gain a main_chat kind and an on/off switch): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-01 (project groups, step 7: project settings rows gained from-group tags and a Broker services row): nothing this spec asserts changed, and it passes.
// asserts: src/changelog/entries.ts
// Rechecked with the project Browser setting (2026-12-08): this contract is unchanged.
import { test, expect, type Locator, type Page } from "@playwright/test";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { conductorHistory, conductorSnapshot } from "./project-dashboard-fixtures";
import { pickCc } from "./cc-select-pick";
import { openJarvis } from "./visual-review-scenes";
import { assistantMsg, fireEvent, installFeedMarks, mountSessionsLayout, mountView, mountViewPhone, openPaletteFor, paletteRow, runPaletteCommand, SESSIONS_BASE_INVOKE, sessionInstance, userMsg, openChat, chatsLoaded } from "./harness";

// Regenerates the pictures the in-app "What's new" panel shows
// (src/changelog/img/<version>/). They are shots of the REAL UI mounted through
// the view harness, never mockups. Capture-only, gated like the other shot specs:
//   $env:CC_CHANGELOG_SHOTS=1; pnpm exec playwright test changelog-assets --workers=1
// then `git add src/changelog/img`. Each shot is cropped to 16:10, the ratio of
// `.wn-shot`, so the card shows all of it. docs/architecture/release-shape.md (What's new section).
const IMG = path.join(process.cwd(), "src", "changelog", "img");
const RATIO = 1.6;

/** Crops to a 16:10 window centred on `target`, padded, never past the page. */
async function shoot(page: Page, target: Locator, version: string, name: string, pad = 28): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error(`no box for ${name}`);
  const vp = page.viewportSize()!;
  let w = box.width + pad * 2;
  let h = box.height + pad * 2;
  if (w / h < RATIO) w = h * RATIO; else h = w / RATIO;
  w = Math.min(w, vp.width);
  h = w / RATIO;
  const x = Math.max(0, Math.min(vp.width - w, box.x + box.width / 2 - w / 2));
  const y = Math.max(0, Math.min(vp.height - h, box.y + box.height / 2 - h / 2));
  await page.screenshot({ path: path.join(IMG, version, `${name}.png`), clip: { x, y, width: w, height: h } });
}

/** Like `shoot`, around several boxes at once (a surface and the menu it opened). */
async function shootUnion(page: Page, boxes: { x: number; y: number; width: number; height: number }[], version: string, name: string, pad: number): Promise<void> {
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  const vp = page.viewportSize()!;
  let w = right - left + pad * 2;
  let h = bottom - top + pad * 2;
  if (w / h < RATIO) w = h * RATIO; else h = w / RATIO;
  w = Math.min(w, vp.width);
  h = w / RATIO;
  const x = Math.max(0, Math.min(vp.width - w, (left + right) / 2 - w / 2));
  const y = Math.max(0, Math.min(vp.height - h, (top + bottom) / 2 - h / 2));
  await page.screenshot({ path: path.join(IMG, version, `${name}.png`), clip: { x, y, width: w, height: h } });
}

const acc = (id: string, label: string, colour: string, icon: string, kind: "subscription" | "api_credit") => ({
  id, label, colour, icon, config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "org-1", subscription_tier: kind === "api_credit" ? "" : "claude_max",
  created_at: "2026-01-01T00:00:00Z", fleet_eligible: false, kind,
});
const hoursAhead = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
const usage = (id: string, session: number, weekly: number) => ({
  account_id: id, captured_at: new Date().toISOString(),
  five_hour: { utilization: session, resets_at: hoursAhead(0.9) },
  seven_day: { utilization: weekly, resets_at: hoursAhead(90) },
});

test.describe("@changelog-assets", () => {
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");

  test("0.2.157 lightbox gallery", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page);
    await page.evaluate(async () => {
      const lightbox = await import("/shared/chat/lightbox.ts");
      const model = await import("/shared/chat/lightbox-gallery-model.ts");
      // Pictures with some content in them, so the shot reads as photos and not flat colour.
      const palettes = [["#1e3a8a", "#38bdf8"], ["#7c2d12", "#fbbf24"], ["#14532d", "#86efac"], ["#581c87", "#f0abfc"]];
      const items = palettes.map(([a, b], i) => {
        const canvas = document.createElement("canvas");
        canvas.width = 960;
        canvas.height = 600;
        const ctx = canvas.getContext("2d")!;
        const sky = ctx.createLinearGradient(0, 0, 0, 600);
        sky.addColorStop(0, a!);
        sky.addColorStop(1, b!);
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, 960, 600);
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.beginPath();
        ctx.moveTo(0, 600);
        ctx.lineTo(0, 430);
        ctx.lineTo(240, 300);
        ctx.lineTo(430, 400);
        ctx.lineTo(650, 250);
        ctx.lineTo(960, 420);
        ctx.lineTo(960, 600);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.beginPath();
        ctx.arc(700 - i * 90, 130, 46, 0, Math.PI * 2);
        ctx.fill();
        return { type: "image" as const, mime: "image/png", base64: canvas.toDataURL("image/png").split(",")[1]!, filename: `photo-${i + 1}.png` };
      });
      lightbox.openLightbox(items[1]!, null, model.galleryOfItems(items, 1));
    });
    await expect(page.locator(".lightbox-slide img")).toBeVisible();
    await expect(page.locator(".lightbox-counter")).toHaveText("2 / 4");
    await page.mouse.move(640, 400);
    await page.waitForTimeout(500);
    // The dev-only TEST BUILD strip would sit on top of the counter.
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.screenshot({ path: path.join(IMG, "0.2.157", "lightbox-gallery.png") });
  });

  test("0.2.157 question card keeps its place", async ({ page }) => {
    const session = sessionInstance();
    await page.setViewportSize({ width: 1280, height: 640 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      },
    });
    await openChat(page, session.session_id);
    await page.locator("#session-pane .session-composer").waitFor();
    const features = ["Dark theme", "Offline mode", "Share sheet", "Keyboard shortcuts", "Export to PDF", "Search history", "Saved filters", "Sync across devices", "Custom icons", "Usage report"];
    await page.evaluate(async (labels) => {
      const qm = await import("/views/sessions/permission-modal/index.ts");
      qm.handleQuestionRequested({
        id: "q-1", session_id: "s1",
        questions: [{
          question: "Which features should ship in this release?", header: "Features", multiSelect: true,
          options: labels.map((label, i) => ({ label, description: i % 2 ? "Small change, mostly copy and spacing." : "Needs the new store and a settings row." })),
        }] as never,
      });
    }, features);
    const card = page.locator(".prompt-card");
    await card.waitFor();
    await page.waitForTimeout(500);
    // Scroll the card body down, pick two options there: the card must stay where it is.
    await page.evaluate(() => { document.querySelector<HTMLElement>(".prompt-card__body")!.scrollTop = 140; });
    const opts = page.locator('.prompt-panel[data-panel="0"] .prompt-q__opts label');
    await opts.nth(5).click();
    await opts.nth(6).click();
    await page.waitForTimeout(500);
    expect(await page.locator(".prompt-card__body").evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.addStyleTag({ content: "body { visibility: hidden !important; } .prompt-card, .prompt-card * { visibility: visible; }" });
    await shoot(page, card, "0.2.157", "question-keeps-place", 20);
  });

  test("0.2.157 secret request card", async ({ page }) => {
    const chats = [
      sessionInstance({ session_id: "main", name: "CV redesign", pid: 101 }),
      sessionInstance({ session_id: "sub-a", name: "Review session code", pid: 102, subchat_of: "main" }),
    ];
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: chats, get_active_sessions: chats, list_subchats_on: ["main"],
        list_pending_prompts: [],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        respond_question: false, respond_secret: true, confirm_question_rendered: null, list_auto_accept: [], set_auto_accept: null,
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await fireEvent(page, "secret-requested", [{ id: "sec-1", session_id: "main", label: "Stripe key", file: "C:\\repo\\.env", key: "API_KEY" }]);
    await fireEvent(page, "question-requested", [{
      id: "q-sub", session_id: "sub-a", display_session_id: "main", seq: 1, sub_name: "Review session code",
      questions: [{ question: "Which branch?", header: "Branch", options: [{ label: "Yes" }, { label: "No" }] }],
    }]);
    await expect(page.locator(".prompt-askers .prompt-asker")).toHaveCount(2);
    await page.locator(".secret-card__input").fill("sk-live-51Hx9example");
    await page.waitForTimeout(600);
    const wrap = page.locator(".prompt-askers-wrap");
    const card = page.locator(".prompt-card");
    await page.addStyleTag({ content: "body { visibility: hidden !important; } .prompt-askers-wrap, .prompt-askers-wrap *, .prompt-card, .prompt-card * { visibility: visible; }" });
    const a = (await wrap.boundingBox())!;
    const b = (await card.boundingBox())!;
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    const w0 = Math.max(a.x + a.width, b.x + b.width) - x0, h0 = Math.max(a.y + a.height, b.y + b.height) - y0;
    let w = w0 + 48, h = h0 + 48;
    if (w / h < RATIO) w = h * RATIO; else h = w / RATIO;
    const cx = Math.max(0, Math.min(1280 - w, x0 + w0 / 2 - w / 2));
    const cy = Math.max(0, Math.min(800 - h, y0 + h0 / 2 - h / 2));
    await page.screenshot({ path: path.join(IMG, "0.2.157", "secret-card.png"), clip: { x: cx, y: cy, width: w, height: h } });
  });

  // 0.2.157 drew the Images tab; 0.2.158 draws the Files tab (names only) of the same card, now Previews, Images, Files, Links.
  for (const [version, name, tab] of [["0.2.157", "attachments-tabs", "images"], ["0.2.158", "attachments-card", "files"]] as const) test(`${version} attachments card tabs`, async ({ page }) => {
    const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (buf: Buffer): number => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type: string, data: Buffer): Buffer => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const out = Buffer.alloc(8 + data.length + 4);
      out.writeUInt32BE(data.length, 0);
      body.copy(out, 4);
      out.writeUInt32BE(crc(body), 8 + data.length);
      return out;
    };
    const png = (w: number, h: number, [r, g, b]: [number, number, number]): string => {
      const raw = Buffer.alloc((w * 3 + 1) * h);
      for (let y = 0; y < h; y++) {
        const band = y > h * 0.35 && y < h * 0.6;
        for (let x = 0; x < w; x++) {
          const o = y * (w * 3 + 1) + 1 + x * 3;
          raw[o] = band ? Math.min(255, r + 70) : r;
          raw[o + 1] = band ? Math.min(255, g + 70) : g;
          raw[o + 2] = band ? Math.min(255, b + 70) : b;
        }
      }
      const head = Buffer.alloc(13);
      head.writeUInt32BE(w, 0);
      head.writeUInt32BE(h, 4);
      head[8] = 8;
      head[9] = 2;
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
    };
    const SEND = "mcp__cc_conductor__send_message";
    const session = sessionInstance();
    const history = [
      userMsg("the login screen as it is now", png(320, 200, [70, 92, 160])),
      { type: "tool_use", tool_name: SEND, input: { kind: "artifact", text: "PR is up: https://github.com/acme/app/pull/42\nCI: https://github.com/acme/app/actions/runs/9001\nSee C:\\proj\\docs\\notes.md and C:\\proj\\docs\\plan.md, C:\\proj\\src\\login\\form.ts, C:\\proj\\src\\login\\form.test.ts" }, id: "t1", timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: "t1", output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
      userMsg("and the empty state", png(320, 200, [150, 80, 110])),
    ];
    const meta = (id: string) => ({
      id, slug: `slug-${id}`, title: `Mockup ${id}`, source: "chat", session_id: session.session_id, version: 1,
      created_at: "2026-11-10T10:00:00Z", published: null, versions: [], shared: false,
    });
    await page.setViewportSize({ width: 1280, height: version === "0.2.157" ? 860 : 1000 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        answers_state: { read: {}, threads: {}, questions: [] }, ask_list_threads: [],
        list_previews: [meta("p2"), meta("p1")],
      },
    });
    await openChat(page, session.session_id);
    const card = page.locator("#session-pane .cdash .cdash-links");
    await expect(card.locator("[data-act='links-tab']")).toHaveCount(4);
    await card.locator(`[data-act='links-tab'][data-tab='${tab}']`).click();
    if (tab === "images") {
      const rows = card.locator(".cdash-irow");
      await expect(rows).toHaveCount(2);
      await expect.poll(() => rows.first().locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    await expect(card.locator(".cdash-llist.is-in")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.addStyleTag({ content: "body { visibility: hidden !important; } .cdash-links, .cdash-links * { visibility: visible; }" });
    if (version === "0.2.157") { await shoot(page, card, version, name, 36); return; }
    // The Result card's button beside it is not what the caption is about.
    await page.getByRole("button", { name: "Got it" }).evaluate((el) => { (el as HTMLElement).style.display = "none"; });
    await shoot(page, card, version, name, 24);
  });

  test("0.2.154 account picker", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [], get_active_sessions: [],
        list_project_groups: [{
          id: "proj1", path: "C:/repo", name: "repo", parent_segment: null, avatar: { kind: "none" },
          tokens_7d: 0, live: 0, any_automated: false, last_active_at: null, path_exists: true,
          worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
        }],
        list_projects: [],
        list_accounts: [
          acc("acct-personal", "Personal", "#8b5cf6", "user", "subscription"),
          acc("acct-work", "Work", "#f5a623", "briefcase", "subscription"),
          acc("acct-credit", "API credit", "#10b981", "user", "api_credit"),
        ],
        resolve_project_account: null, project_last_activity_at: 0, count_ai_todos: 0,
        list_claude_md_scopes: [{ rel_path: "", label: "Repo root", nested: false }],
        get_settings: { theme: "void", default_account_id: "acct-personal" },
        get_history: [],
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        get_usage_map: { "acct-personal": usage("acct-personal", 20, 49), "acct-work": usage("acct-work", 100, 62) },
        get_api_credit_status: {
          "acct-credit": {
            account_id: "acct-credit", max_grant_remaining_cents: 17427, max_grant_total_cents: 20000,
            max_grant_expires_at: "2026-11-30T00:00:00Z", purchased_remaining_cents: 0, spend_cents: 2573,
            limit_cents: 20000, spend_resets_at: "2026-12-01T00:00:00Z", fetched_at: "2026-11-16T12:00:00Z",
            blocked: false, block_reason: null, error: null,
          },
        },
      },
    });
    await page.locator(".view-sessions .sessions-layout").waitFor();
    await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).triggerNewSessionGlobal()); // New chat has no default keys
    await page.locator(".project-picker-row").click();
    await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
    await page.locator("#session-pane .sb-account-btn").click();
    const card = page.locator(".cam-modal-card");
    await expect(card.locator(".cam-limit")).toHaveCount(3);
    // Hover the first row so the figures show as inline text, as the release note says.
    await card.locator(".cam-row").first().hover();
    await page.waitForTimeout(400);
    await page.addStyleTag({ content: "body { visibility: hidden !important; } .cam-modal-card, .cam-modal-card * { visibility: visible; }" });
    await shoot(page, card, "0.2.154", "account-picker");
  });

  test("0.2.154 missed items panel", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 640 });
    await mountView(page);
    await page.evaluate(async () => {
      const mod = await import("/missed-panel.ts");
      mod.updateMissedPanel([
        { id: "m-1", name: "Reply to the release thread", time: "Nov 15, 08:00", kind: "message" },
        { id: "m-2", name: "New chat: alpha", time: "Nov 15, 09:15", kind: "new_chat" },
        { id: "m-3", name: "Rerun the flaky spec", time: "Nov 14, 17:00", kind: "message" },
      ], () => {});
    });
    await page.addStyleTag({ content: "body { visibility: hidden !important; } .missed-panel, .missed-panel * { visibility: visible; }" });
    const panel = page.locator(".missed-panel");
    await expect(panel.locator(".missed-row")).toHaveCount(3);
    await expect(panel.locator("[data-close]")).toBeVisible();
    await shoot(page, panel, "0.2.154", "missed-items", 40);
  });

  test("0.2.153 ordered question", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 640 });
    await mountView(page);
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        questions: [{
          question: "Which should Claude build first?",
          header: "Build order",
          domain: "arch",
          ordered: true,
          options: [
            { label: "Share sheet", description: "Needs the new store." },
            { label: "Offline mode" },
            { label: "Polish pass", description: "Copy and spacing only." },
            { label: "Docs" },
          ],
        }],
        submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip", supportsExtras: true,
        onSubmit: () => {}, onCancel: () => {},
      });
    });
    // Only the card: the dashboard behind it would show through as noise.
    await page.addStyleTag({ content: "body { visibility: hidden !important; } .prompt-card, .prompt-card * { visibility: visible; }" });
    const card = page.locator(".prompt-card");
    const row = (label: string) => card.locator(".prompt-opt--ordered", { hasText: label });
    await row("Polish pass").click();
    await row("Share sheet").click();
    await row("Docs").click();
    await expect(row("Docs").locator(".prompt-opt__rank")).toHaveText("3");
    await shoot(page, card, "0.2.153", "ordered-question", 20);
  });

  // ---- 0.2.158 ---------------------------------------------------------------------------------
  const V158 = "0.2.158";
  const CV = "C:/Projects/cv-site";
  const tool158 = (name: string, input: Record<string, unknown>, id: string) => [
    { type: "tool_use", tool_name: name, input, id, timestamp: 0, parent_tool_use_id: null },
    { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
  ];
  const ctx158 = { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 };
  /** Shows only `selector`'s subtree, so the picture is the thing the caption is about. */
  const only = (page: Page, selector: string) =>
    page.addStyleTag({ content: `body { visibility: hidden !important; } ${selector}, ${selector} * { visibility: visible; } #test-build-banner { display: none !important; }` });

  test("0.2.158 continue the plan card", async ({ page }) => {
    const AWAY = "2026-11-21T10:00:00Z";
    const chat = (id: string, name: string, pid: number, over: Record<string, unknown> = {}) =>
      sessionInstance({ session_id: id, name, pid, cwd: CV, project_id: "p-cv", ...over } as never);
    const rows = [
      chat("main", "CV redesign", 101, { hidden_at: AWAY, frozen: true, busy: false, awaiting: "done" }),
      ...[["sub-api", "API"], ["sub-web", "Web"], ["sub-deploy", "Deploy"], ["sub-docs", "Docs"]].map(([id, name], i) =>
        chat(id!, name!, 102 + i, { subchat_of: "main", frozen: true, busy: false, awaiting: null })),
    ];
    const paused = [
      { sub_id: "sub-api", name: "API", prior: "working", needs_continue: true, machine_id: null, after: [] },
      { sub_id: "sub-web", name: "Web", prior: "held", needs_continue: false, machine_id: null, after: ["sub-api"] },
      { sub_id: "sub-deploy", name: "Deploy", prior: "held", needs_continue: false, machine_id: null, after: ["sub-web"] },
      { sub_id: "sub-docs", name: "Docs", prior: "idle", needs_continue: false, machine_id: null, after: [] },
    ];
    // A daemon that remembers: a reopen clears `hidden_at` on the main row (the same wrapper continue-plan.view.spec.ts installs).
    await page.addInitScript((s: { rows: Array<Record<string, unknown>>; paused: unknown[] }) => {
      let tauri: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } } | undefined;
      Object.defineProperty(window, "__TAURI__", {
        configurable: true,
        get: () => tauri,
        set: (v) => {
          const real = v.core.invoke;
          v.core.invoke = (cmd: string, args?: Record<string, unknown>) => {
            const answer = (value: unknown): Promise<unknown> => Promise.resolve(JSON.parse(JSON.stringify(value)));
            const main = s.rows.find((r) => r.session_id === "main");
            if (cmd === "list_instances" || cmd === "get_active_sessions") return answer(s.rows);
            if (cmd === "reopen_main_chat") {
              if (main) { main.hidden_at = null; main.frozen = false; }
              return answer({ ok: true, state: { hidden: false, paused: s.paused, unreadable: false } });
            }
            if (cmd === "put_away_paused") return answer({ hidden: !!main?.hidden_at, paused: s.paused, unreadable: false });
            return real(cmd, args);
          };
          tauri = v;
        },
      });
    }, { rows: rows as never, paused });
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"],
        list_projects: [{ id: "p-cv", path: CV, name: "cv-site", default_model: null, default_effort: null, main_chat_id: "main" }],
        start_session: "real-new", send_message: null, unfreeze_session: null, set_auto_accept: null,
        set_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" }, clear_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        context_status: null, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
    await page.evaluate(() => {
      (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
        .__launchDraftForTest({ path: "C:/Projects/cv-site", name: "cv-site" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: true });
    });
    const input = page.locator("#session-pane .session-composer .composer-textarea");
    await input.waitFor();
    await expect(page.locator(".dmr-line").filter({ hasText: "Reopens" }).first()).toBeVisible();
    await input.fill("add a contact form");
    await page.locator("#session-pane .session-composer .composer-send").click();
    const part = page.locator("#session-pane .continue-plan");
    await expect(part).toBeVisible();
    await page.waitForTimeout(600);
    await only(page, "#session-pane");
    await shoot(page, part, V158, "continue-plan", 90);
  });

  // 0.2.158's turn-into-project.png has no shot here: that dialog was replaced by "Turn into main
  // chat", so the shipped picture stays as it is.

  test("0.2.158 idle chats hide by themselves", async ({ page }) => {
    const chat = (id: string, name: string, pid: number, over: Record<string, unknown> = {}) =>
      sessionInstance({ session_id: id, name, pid, cwd: `C:/Projects/${name.toLowerCase()}`, awaiting: "done", ...over } as never);
    const rows = [chat("a", "Alpha", 101, { busy: true, awaiting: null }), chat("b", "Bravo", 102), chat("c", "Charlie", 103)];
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: rows, get_active_sessions: rows,
        
        get_project_icon: null, get_project_tech: null,
        get_hidden_chats: { sessions: [], projects: [] }, update_hidden_chats: { sessions: [], projects: [] },
      },
    });
    await page.locator('#sessions-list li[data-session-id="b"]').waitFor();
    await fireEvent(page, "hidden-chats-changed", [{ sessions: ["b", "c"], projects: [] }]);
    await expect(page.locator("#sessions-list li[data-heads-hidden] .chat-head-count")).toHaveText("2");
    await page.waitForTimeout(800);
    await only(page, "#sessions-list");
    await page.addStyleTag({ content: "#sessions-list { zoom: 2; }" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(IMG, V158, "idle-hidden.png"), clip: { x: 0, y: 140, width: 400, height: 250 } });
  });

  test("0.2.158 suggestion chips stay whole", async ({ page }) => {
    const session = sessionInstance();
    const SEND = "mcp__cc_conductor__send_message";
    const long = "A long paragraph so the message wraps over several lines and the transcript grows well past one screen. ".repeat(6);
    const history: unknown[] = [];
    for (let i = 0; i < 8; i++) history.push({ type: "user_message", content: [{ type: "text", text: `step ${i}` }], timestamp: 0 }, ...tool158(SEND, { kind: "report", verdict: `Step ${i} done`, text: long }, `c${i}`));
    history.push(
      ...tool158("mcp__cc_conductor__write_plan", { steps: [{ text: "Fix the board id", status: "done" }, { text: "Open the PR", status: "active" }, { text: "Release", status: "pending" }] }, "cp"),
      ...tool158(SEND, { kind: "artifact", text: "PR https://github.com/acme/app/pull/42 and CI https://github.com/acme/app/actions/runs/9001.", next_actions: ["Push main", "Refresh the draft now", "Talk regional plush and kid tests"] }, "ca"),
    );
    await page.setViewportSize({ width: 1280, height: 620 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        answers_state: { read: {}, threads: {}, questions: [] }, ask_list_threads: [], list_previews: [],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await openChat(page, session.session_id);
    await expect(page.locator("#session-pane .next-chip")).toHaveCount(3);
    await page.evaluate(() => { const m = document.querySelector("#session-pane .cdash-body")!; m.scrollTop = m.scrollHeight; });
    await page.waitForTimeout(600);
    await only(page, "#session-pane");
    // The Feed above would be cut mid-text by the crop; the picture is about the chips and the message box.
    await page.locator("#session-pane .cdash-feed").evaluate((el) => { (el as HTMLElement).style.display = "none"; });
    // The chips and the message box under them, with the end of the dashboard fading into them.
    const sb = (await page.locator("#session-pane .next-chip-slot").boundingBox())!;
    const shell = (await page.locator("#session-pane .composer-shell").boundingBox())!;
    const cw = 560, ch = cw / RATIO;
    await page.screenshot({ path: path.join(IMG, V158, "chips-whole.png"), clip: { x: shell.x - 20, y: sb.y + 80 - ch, width: cw, height: ch } });
  });

  // ---- 0.2.159 ---------------------------------------------------------------------------------
  const V159 = "0.2.159";
  const MIN159 = 60_000;
  const NOW159 = Date.parse("2026-11-23T14:00:00");
  const ago159 = (ms: number): string => new Date(NOW159 - ms).toISOString();
  type Over159 = Parameters<typeof sessionInstance>[0];
  const chat159 = (id: string, name: string, pid: number, over: Over159 = {}) => sessionInstance({ session_id: id, name, pid, cwd: CV, ...over });
  const sub159 = (id: string, name: string, pid: number, over: Over159 = {}) =>
    chat159(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, started_at: ago159(12 * MIN159), ...over });
  const PLAN159 = [
    { text: "Read the brief", status: "done" }, { text: "Write the card", status: "done" }, { text: "Render it", status: "active" }, { text: "Verify", status: "pending" },
  ];
  const dash159 = (extra: Record<string, unknown>) => ({
    ...SESSIONS_BASE_INVOKE,
    list_subchats_on: ["main"],
    load_history_page: { events: [userMsg("build the lanes")], oldest_seq: 0, newest_seq: 1, has_more: false },
    context_status: ctx158, list_session_images: { images: [] }, get_sub_brief: { brief: null }, list_previews: [],
    freeze_session: null, unfreeze_session: null, cancel_turn: null, send_message: null, detach_window: null,
    ...extra,
  });
  const subscription159 = { id: "acct-sub", label: "Claude personal", colour: "#d97757", icon: "sparkle", config_dir: "", chrome_profile_dir: "", email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z", fleet_eligible: false, kind: "subscription" };
  const endpoint159 = (id: string, label: string, preset: string, base_url: string, models: string[]) => ({
    ...subscription159, id, label, colour: "#4ea1ff", icon: "key", email: "", org_uuid: "", subscription_tier: "", kind: "endpoint",
    endpoint: { preset, base_url, auth_style: "bearer", models },
  });

  test("0.2.159 plan card lists features with a trail of chat icons", async ({ page }) => {
    const rows = [
      chat159("main", "CV redesign", 101),
      sub159("sub-build", "pc-1804 build lanes", 102, { subchat_finished: true, awaiting: "done", started_at: ago159(50 * MIN159), progress: { plan: null, state_since: ago159(30 * MIN159) } }),
      sub159("sub-review", "pc-1804 review lanes", 103, { busy: true, started_at: ago159(20 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(2 * MIN159) } }),
      sub159("sub-ask", "pc-1804 fix lanes", 104, { awaiting: "question", started_at: ago159(5 * MIN159) }),
      sub159("sub-ticket", "sc-56709 invite modal", 105, { busy: true, started_at: ago159(8 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } }),
      sub159("sub-queued", "Contact form", 106, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "Invite modal" } as never }),
    ];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({ list_instances: rows, get_active_sessions: rows, list_subchat_cards: [] }),
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash .cdash-plan");
    await expect(plan.locator(".pf-feat")).toHaveCount(3);
    await page.waitForTimeout(800);
    await only(page, ".cdash-plan");
    await shoot(page, plan, V159, "plan-features", 24);
  });

  test("0.2.159 no project chat is a main chat of its own", async ({ page }) => {
    const VAULT = "C:/Users/tecno/Documents/ObsidianVault";
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [], get_active_sessions: [], list_subchats_on: [],
        list_projects: [{ id: "p-vault", path: VAULT, name: "ObsidianVault", default_model: null, default_effort: null, main_chat_id: null }],
        dashboard_list_targets: [{ target: { kind: "group", id: "g-vault", name: "ObsidianVault", repos: [{ cwd: VAULT, name: "ObsidianVault", project_id: null }] }, last_active_ms: 0, live_count: 0, question_count: 0, working_count: 0 }],
        start_session: "real-new", send_message: null, set_auto_accept: null,
        set_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" }, clear_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        context_status: null, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
    await page.evaluate((p) => {
      (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
        .__launchDraftForTest({ path: p, name: "ObsidianVault" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: false, plainChat: true });
    }, VAULT);
    const route = page.locator("#session-pane .draft-main-route");
    await route.waitFor();
    await route.locator(".slider").click();
    await expect(route.locator(".dmr-line")).toHaveText("A main chat of its own");
    await page.locator("#session-pane .session-composer .composer-textarea").fill("sketch the shop site with me");
    await page.waitForTimeout(600);
    await only(page, "#session-pane");
    const shell = page.locator("#session-pane .composer-shell");
    const rb = (await route.boundingBox())!;
    const sb = (await shell.boundingBox())!;
    const w = sb.width + 40, h = w / RATIO;
    const cy = (rb.y + sb.y + sb.height) / 2 - 20;
    await page.screenshot({ path: path.join(IMG, V159, "no-project-main.png"), clip: { x: Math.max(0, sb.x - 20), y: Math.max(0, cy - h / 2), width: w, height: h } });
  });

  test("0.2.159 a put-away chat is closed everywhere", async ({ page }) => {
    // The rows the daemon hands a client: the put-away main chat and its paused subs are left out of the list.
    const rows = [
      sessionInstance({ session_id: "plain", name: "Plain chat", pid: 110, cwd: "C:/Projects/other", project_id: "p2", awaiting: "done" } as never),
      sessionInstance({ session_id: "plain2", name: "Another chat", pid: 111, cwd: "C:/Projects/other", project_id: "p2", awaiting: "done" } as never),
    ];
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_projects: [{ id: "p1", path: CV, name: "cv-site", main_chat_id: "main" }],
        list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"],
        get_project_icon: null, get_project_tech: null,
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        context_status: null, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await chatsLoaded(page);
    await page.waitForTimeout(800);
    await expect(page.locator('#sessions-list li[data-session-id="main"]')).toHaveCount(0);
    await expect(page.locator("#sessions-list li[data-heads-hidden]")).toHaveCount(0);
    await expect(page.locator("#sessions-list li[data-session-id]")).toHaveCount(2);
    await only(page, "#sessions-list");
    await page.addStyleTag({ content: "#sessions-list { zoom: 2; }" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(IMG, V159, "put-away-closed.png"), clip: { x: 0, y: 100, width: 400, height: 250 } });
  });

  test("0.2.159 dictation words stay while the rewrite lands", async ({ page }) => {
    const session = sessionInstance();
    await page.setViewportSize({ width: 820, height: 512 });
    const dictationHistory = [userMsg("what is left on the footer"), assistantMsg("The links and the legal line are done. The contact form is the last piece.")];
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [session], get_active_sessions: [session],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: dictationHistory, oldest_seq: 0, newest_seq: dictationHistory.length, has_more: false },
        context_status: ctx158, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await openChat(page, session.session_id);
    const input = page.locator("#session-pane .session-composer .composer-textarea");
    await input.waitFor();
    await input.fill("add a contact form to the footer with name email and message fields and a send button");
    // The mic only shows while recording; the recording style is the one the real button wears.
    await page.locator("#session-pane .composer-mic").evaluate((el) => el.classList.add("recording"));
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: "#test-build-banner, #session-pane .session-header, #sessions-list, .view-header { display: none !important; }" });
    await page.waitForTimeout(300);
    const cb = (await page.locator("#session-pane .composer-shell").boundingBox())!;
    const dw = cb.width + 48, dh = dw / RATIO;
    await page.screenshot({ path: path.join(IMG, V159, "dictation.png"), clip: { x: Math.max(0, cb.x - 24), y: Math.max(0, cb.y + cb.height + 24 - dh), width: dw, height: dh } });
  });

  test("0.2.159 models and providers page", async ({ page }) => {
    const credit = { ...subscription159, id: "acct-credit", label: "API credit", colour: "#10b981", icon: "key", org_uuid: "console-org", subscription_tier: "", kind: "api_credit" };
    const accounts = [subscription159, credit, endpoint159("acct-kimi", "Kimi Code", "kimi_code", "https://api.kimi.ai/coding/", ["k3.1-pro"]), endpoint159("acct-ds", "DeepSeek", "deepseek", "https://api.deepseek.com/anthropic", ["deepseek-v4-pro", "deepseek-flash"])];
    const routing = { groups: { personal: {
      build: { account_id: "acct-ds", model: "deepseek-v4-pro", effort: "high", fallback: { kind: "wait" } },
      plan: { account_id: "acct-sub", model: "opus", effort: "xhigh", range: { min_model: "sonnet", max_model: "opus" } },
    }, client: {} } };
    await page.setViewportSize({ width: 1100, height: 900 });
    await mountView(page, {
      view: "settings-models",
      invoke: {
        list_accounts: accounts,
        list_projects: [{ id: "p1", path: "C:/a", name: "cv-site", payment_group: "personal" }, { id: "p3", path: "C:/c", name: "shop-site", payment_group: "client" }],
        get_settings: { theme: "void", routing }, save_settings: null, add_endpoint_account: {}, remove_account: null,
        get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
        get_auth_state_map: {}, get_terminal_identity: null, get_api_credit_status: {},
      },
    });
    await page.locator(".view-settings-models .mp-tr:not(.is-loading)").first().waitFor();
    await page.waitForTimeout(900);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    // Scrolled a little so the first role cards of Who does what sit under the tabs.
    await page.locator(".mp-page .view-body").evaluate((el) => { el.scrollTop = 80; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(IMG, V159, "models-providers.png"), clip: { x: 0, y: 0, width: 1100, height: 1100 / RATIO } });
  });

  test("0.2.159 project settings payment group", async ({ page }) => {
    const CWD = "C:/work/demo";
    await page.setViewportSize({ width: 700, height: 900 });
    await mountView(page, {
      view: "settings-appearance",
      invoke: {
        list_accounts: [subscription159, endpoint159("acct-ds", "DeepSeek", "deepseek", "https://api.deepseek.com/anthropic", ["deepseek-v4-pro", "deepseek-flash"])],
        resolve_project_account: null, get_ticket_tracker: null,
        list_projects: [{ id: "p1", path: CWD, name: "demo", payment_group: "client", routing_overrides: { build: { account_id: "acct-ds", model: "deepseek-flash" }, review: { account_id: "acct-sub", model: "opus", effort: "high" } } }],
        get_settings: { routing: { groups: { personal: { build: { account_id: "acct-sub", model: "opus", effort: "high" } }, client: { build: { account_id: "acct-sub", model: "sonnet" }, review: { account_id: "acct-sub", model: "sonnet" } } } } },
        update_project: null, ensure_project: { id: "p1", path: CWD },
      },
    });
    await page.locator(".kit-row").first().waitFor();
    await page.evaluate(async (cwd) => {
      await import("/views/sessions/project-dashboard/pd-cards.css");
      const { renderProjectSettings } = await import("/views/sessions/project-dashboard/project-config/project-settings.ts");
      const host = document.createElement("div");
      host.id = "rail";
      host.style.cssText = "width:300px;padding:16px;position:absolute;top:0;left:0;background:var(--color-background)";
      document.body.appendChild(host);
      await renderProjectSettings(host, cwd);
    }, CWD);
    await page.locator("#rail #paymentGroupSelect").waitFor();
    await expect(page.locator("#paymentGroupRows .mp-diff")).toHaveCount(2);
    await page.waitForTimeout(700);
    await page.evaluate(() => { for (const el of Array.from(document.body.children)) if (el.id !== "rail") (el as HTMLElement).style.display = "none"; });
    // The rail's Payment group block: the select, its override rows and the Change a role button.
    const sel = (await page.locator("#paymentGroupSelect").boundingBox())!;
    const add = (await page.locator("#paymentGroupAdd").boundingBox())!;
    const h = add.y + add.height - sel.y + 140, w = h * RATIO;
    await page.screenshot({ path: path.join(IMG, V159, "payment-group.png"), clip: { x: 0, y: Math.max(0, sel.y - 80), width: w, height: w / RATIO } });
  });

  // ---- 0.2.160 ---------------------------------------------------------------------------------
  const V160 = "0.2.160";

  test("0.2.160 a main chat always has its Plan card", async ({ page }) => {
    const rows = [chat159("main", "CV redesign", 101)];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({ list_instances: rows, get_active_sessions: rows, list_subchat_cards: [] }),
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash .cdash-plan");
    await expect(plan.locator(".cdash-pnone")).toHaveText("No chats in progress.");
    await page.waitForTimeout(800);
    await only(page, ".cdash-plan");
    await shoot(page, plan, V160, "plan-always", 24);
  });

  test("0.2.160 the phone opens a chat after an update with fewer bytes", async ({ page }) => {
    const session = sessionInstance({ session_id: "phone-chat", name: "CV redesign", pid: 101, cwd: CV });
    // Only the user message: the phone harness page draws no assistant reply from this mock, so the picture would otherwise differ from the mock.
    const hist = [userMsg("what is left on the footer")];
    await page.setViewportSize({ width: 640, height: 400 });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [session], get_active_sessions: [session],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: hist, oldest_seq: 0, newest_seq: hist.length, has_more: false },
        context_status: ctx158, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await openChat(page, session.session_id);
    await expect(page.getByText("what is left on the footer")).toBeVisible();
    await page.waitForTimeout(800);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(IMG, V160, "phone-first-open.png") });
  });

  const V161 = "0.2.161";
  const sums161 = (input: number, output: number) => ({ input, output, cache_read: 0, cache_creation: 0, turns: 3 });
  const prov161 = (id: string, source: string, over: Record<string, unknown> = {}) => ({
    account_id: id, fetched_at: new Date().toISOString(), windows: [], balances: [], spend: null, available: null, error: null, source, ...over,
  });
  const tok161 = (id: string, week: number) => ({ account_id: id, five_hour: sums161(week / 4, week / 4), today: sums161(week / 4, week / 4), seven_day: sums161(week / 2, week / 2) });
  const credit161 = { ...subscription159, id: "acct-credit", label: "API credit", colour: "#10b981", icon: "sparkle", org_uuid: "console-org", subscription_tier: "", kind: "api_credit" };
  const accounts161 = [
    subscription159, credit161,
    endpoint159("acct-kimi", "Kimi Code", "kimi_code", "https://api.kimi.ai/coding/", ["k3.1-pro"]),
    endpoint159("acct-ds", "DeepSeek", "deepseek", "https://api.deepseek.com/anthropic", ["deepseek-v4-pro", "deepseek-flash"]),
  ];
  const routing161 = { groups: { personal: {
    build: { account_id: "acct-ds", model: "deepseek-v4-pro", effort: "high", fallback: { kind: "wait" } },
    plan: { account_id: "acct-sub", model: "opus", effort: "xhigh", range: { min_model: "sonnet", max_model: "opus" } },
  }, client: {} } };
  async function mountAccounts161(page: Page, providerUsage: unknown, view = "settings-accounts"): Promise<void> {
    await page.setViewportSize({ width: 1100, height: 900 });
    await mountView(page, {
      view,
      invoke: {
        list_accounts: accounts161,
        list_projects: [{ id: "p1", path: "C:/a", name: "cv-site", payment_group: "personal" }],
        get_settings: { theme: "void", routing: routing161, default_account_id: "acct-sub" }, save_settings: null, add_endpoint_account: {}, remove_account: null,
        get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
        get_auth_state_map: {}, get_terminal_identity: null, get_api_credit_status: {}, get_provider_usage: providerUsage,
      },
    });
    await page.locator(view === "settings-accounts" ? "#acc-list .acc-row" : ".view-settings-models .mp-tr:not(.is-loading)").first().waitFor();
    await page.waitForTimeout(900);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  }

  test("0.2.161 one Accounts and models page", async ({ page }) => {
    await mountAccounts161(page, { usage: {}, tokens: {} });
    await page.screenshot({ path: path.join(IMG, V161, "accounts-models.png"), clip: { x: 0, y: 0, width: 1100, height: 1100 / RATIO } });
  });

  test("0.2.161 provider accounts show what is left", async ({ page }) => {
    const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
    await mountAccounts161(page, {
      usage: {
        "acct-ds": prov161("acct-ds", "deepseek", { balances: [{ currency: "USD", amount: 12.4 }], available: true }),
        "acct-kimi": prov161("acct-kimi", "kimi_code", { windows: [{ label: "5h", used_pct: 42, resets_at: inHours(2) }] }),
      },
      tokens: { "acct-ds": tok161("acct-ds", 1_800_000), "acct-kimi": tok161("acct-kimi", 600_000) },
      plan_usage: { "acct-kimi": true },
    });
    const first = (await page.locator("#acc-list .acc-row").nth(2).boundingBox())!;
    await page.locator(".mp-page .view-body").evaluate((el, top) => { el.scrollTop = top; }, Math.max(0, first.y - 140));
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(IMG, V161, "provider-usage.png"), clip: { x: 0, y: 0, width: 1100, height: 1100 / RATIO } });
  });

  test("0.2.161 Who does what shows the model ladder", async ({ page }) => {
    await mountAccounts161(page, { usage: {}, tokens: {} }, "settings-models");
    await page.waitForTimeout(600);
    await page.locator(".mp-page .view-body").evaluate((el) => { el.scrollTop = 80; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(IMG, V161, "who-does-what.png"), clip: { x: 0, y: 0, width: 1100, height: 1100 / RATIO } });
  });

  // ---- 0.2.162 ---------------------------------------------------------------------------------
  const V162 = "0.2.162";
  const ASK162 = "mcp__cc_conductor__ask_user_question";

  test("0.2.162 a missed question is a line of the Plan card", async ({ page }) => {
    const T0 =Math.floor(NOW159 / 1000) - 600;
    const rows = [
      chat159("main", "CV redesign", 101),
      sub159("sub-work", "Contact form", 102, { busy: true, started_at: ago159(10 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } }),
    ];
    const history = [
      { type: "user_message", content: [{ type: "text", text: "tidy the old demo folders" }], timestamp: T0 },
      { type: "tool_use", tool_name: ASK162, id: "toolu_missed", timestamp: T0 + 60, parent_tool_use_id: null, input: { questions: [{ question: "Delete the wedding_dj folder now?", options: [{ label: "Yes" }, { label: "No" }] }] } },
      { type: "tool_result", tool_use_id: "toolu_missed", output: { type: "text", text: "{\"acknowledged\":true,\"note\":\"The card is shown.\"}" }, is_error: false, timestamp: T0 + 60 },
    ];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({
        list_instances: rows, get_active_sessions: rows, list_subchat_cards: [], list_pending_prompts: [], get_skipped_question_marks: [], respond_question: false,
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      }),
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash .cdash-plan");
    await expect(plan.locator(".pq-host .pf-row")).toHaveCount(1);
    await page.waitForTimeout(800);
    await only(page, ".cdash-plan");
    await shoot(page, plan, V162, "missed-question", 24);
  });

  test("0.2.162 the chats of one job are one Plan line", async ({ page }) => {
    const rows = [
      chat159("main", "CV redesign", 101),
      sub159("b1", "Bridge sub 1 reconnect", 102, { subchat_finished: true, awaiting: "done", started_at: ago159(50 * MIN159), progress: { plan: null, state_since: ago159(30 * MIN159) } }),
      sub159("b2", "Bridge sub 2 parking", 103, { busy: true, started_at: ago159(20 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(2 * MIN159) } }),
      sub159("b3", "Bridge sub 3 blocked detector", 104, { busy: true, started_at: ago159(12 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } }),
      sub159("b4", "Bridge sub 4 adopt tab", 105, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "Bridge sub 3 blocked detector" } as never }),
      sub159("footer", "Footer links", 106, { busy: true, started_at: ago159(8 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } }),
    ];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({ list_instances: rows, get_active_sessions: rows, list_subchat_cards: [] }),
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash .cdash-plan");
    await expect(plan.locator(".pf-feat")).toHaveCount(2);
    await page.waitForTimeout(800);
    await only(page, ".cdash-plan");
    await shoot(page, plan, V162, "plan-one-line", 24);
  });

  test("0.2.162 a What's new card opens fullscreen", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions",
      invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [], is_daemon_connected: true, get_app_version: V162 },
    });
    await page.locator("#session-pane .wn-btn").click();
    await page.locator("#session-pane .wn-panel .wn-card").nth(2).locator(".wn-shot").click();
    await expect(page.locator(".lightbox-slide img")).toBeVisible();
    await expect(page.locator(".lightbox-counter")).toHaveText("3 / 5");
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(IMG, V162, "cards-fullscreen.png") });
  });

  // ---- 0.2.163 ---------------------------------------------------------------------------------
  const V163 = "0.2.163";
  const bridge163 = (n: number, pid: number, state: "done" | "busy" | "queued") => {
    const name = `Bridge sub ${n}`;
    if (state === "done") return sub159(`b${n}`, name, pid, { subchat_finished: true, awaiting: "done", started_at: ago159((60 - n) * MIN159), progress: { plan: null, state_since: ago159((40 - n * 3) * MIN159) } });
    if (state === "busy") return sub159(`b${n}`, name, pid, { busy: true, started_at: ago159(15 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } });
    return sub159(`b${n}`, name, pid, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "Bridge sub 5" } as never });
  };

  test("0.2.163 a busy Plan line folds its chats into +N", async ({ page }) => {
    const states = ["done", "done", "done", "busy", "busy", "queued", "queued"] as const;
    const rows = [chat159("main", "CV redesign", 101), ...states.map((s, i) => bridge163(i + 1, 102 + i, s))];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({ list_instances: rows, get_active_sessions: rows, list_subchat_cards: [] }),
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash .cdash-plan");
    await expect(plan.locator(".pf-fold").first()).toBeVisible();
    await page.waitForTimeout(800);
    await only(page, ".cdash-plan");
    await shoot(page, plan, V163, "plan-fold", 24);
  });

  // ---- 0.2.165 ---------------------------------------------------------------------------------
  const V165 = "0.2.165";
  const SEND165 = "mcp__cc_conductor__send_message";
  let tool165 = 0;
  const send165 = (input: Record<string, unknown>) => {
    const id = `t${++tool165}`;
    return [
      { type: "tool_use", tool_name: SEND165, input, id, timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
    ];
  };
  const HISTORY165 = [
    userMsg("is the board id stored per project?"),
    ...send165({ kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id.\n\n- Shortcut next to it\n- Trello in the same row" }),
    ...send165({ kind: "do_this", verdict: "Add the Trello key", text: "Paste the Trello API key in the key modal." }),
    ...send165({ kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }),
  ];
  const CONTEXT165 = {
    started_by: { role: "user", text: "is the board id stored per project?", at_ms: 0, brief: false },
    earlier: [{ role: "assistant", text: "Reading the tracker settings first.", at_ms: 0, brief: false }],
    has_more: false,
  };
  async function openFeed165(page: Page): Promise<Locator> {
    const session = sessionInstance();
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: HISTORY165, oldest_seq: 0, newest_seq: HISTORY165.length, has_more: false },
      },
    });
    await installFeedMarks(page, { context: CONTEXT165 });
    await openChat(page, session.session_id);
    const feed = page.locator("#session-pane .cdash-left .cdash-feed");
    await expect(feed.locator(".fd-row")).toHaveCount(3);
    await page.waitForTimeout(800);
    return feed;
  }

  test("0.2.165 the Feed draws Claude's messages as coloured rows", async ({ page }) => {
    const feed = await openFeed165(page);
    await only(page, ".cdash-feed");
    await shoot(page, feed, V165, "feed-rows", 24);
  });

  test("0.2.165 a row opens into its context", async ({ page }) => {
    const feed = await openFeed165(page);
    const r = feed.locator(".fd-row", { has: page.locator(".fd-verdict", { hasText: "Yes, per project" }) });
    await r.click();
    await r.locator(".fd-ctx-t").click();
    await expect(r.locator(".fd-ctx")).toHaveClass(/is-open/);
    await page.waitForTimeout(500);
    await only(page, ".cdash-feed");
    await shoot(page, feed, V165, "feed-context", 24);
  });

  test("0.2.165 Reply quotes a row above the message box", async ({ page }) => {
    const feed = await openFeed165(page);
    const r = feed.locator(".fd-row", { has: page.locator(".fd-verdict", { hasText: "Add the Trello key" }) });
    await r.hover();
    await r.click({ button: "right", position: { x: 140, y: 14 } });
    await page.locator('.fd-menu .fd-menu-item[data-id="reply"]').click();
    const strip = page.locator("#session-pane .composer-reply");
    await expect(strip).toBeVisible();
    await page.keyboard.type("Done, key added");
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.setViewportSize({ width: 720, height: 450 });
    await page.waitForTimeout(500);
    await only(page, ".cdash-feed, .session-composer");
    await page.screenshot({ path: path.join(IMG, V165, "feed-reply.png") });
  });

  // ---- 0.2.166 ---------------------------------------------------------------------------------
  const V166 = "0.2.166";
  const D166 = { id: "d1", label: "The 6 endpoints it hits", body_md: "- `GET /1/members/me/boards`\n- `GET /1/boards/{id}/lists`\n- `GET /1/boards/{id}/cards`\n- `GET /1/cards/{id}/actions`\n- `GET /1/cards/{id}/checklists`\n- `GET /1/tokens/{token}`" };
  const HISTORY166 = [
    userMsg("is the Trello sync read only?"),
    ...send165({ kind: "answer", verdict: "Yes, the Trello token only needs read access", text: "Every call the sync makes is a GET. Checked [the 6 endpoints it hits](#d:d1).", details: [D166] }),
    ...send165({ kind: "report", verdict: "Fixed, tests pass", tone: "good", text: "The Feed keeps a sub's answer until Joe dismisses it.", done: ["Sub answers stay"] }),
  ];

  test("0.2.166 a Feed detail opens as a card beside its row", async ({ page }) => {
    const session = sessionInstance();
    await page.setViewportSize({ width: 1500, height: 780 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: HISTORY166, oldest_seq: 0, newest_seq: HISTORY166.length, has_more: false },
      },
    });
    await installFeedMarks(page, { context: { started_by: null, earlier: [], has_more: false } });
    await openChat(page, session.session_id);
    const feed = page.locator("#session-pane .cdash-left .cdash-feed");
    await expect(feed.locator(".fd-row")).toHaveCount(2);
    await page.waitForTimeout(800);
    const answer = feed.locator(".fd-row", { has: page.locator(".fd-verdict", { hasText: "Yes, the Trello token" }) });
    await answer.click();
    await answer.locator('.fd-dlink[data-d="d1"]').click();
    const card = page.locator("#session-pane .fd-rail .fd-dcard:not(.is-leaving)");
    await expect(card).toHaveCount(1);
    await page.waitForTimeout(900);
    await only(page, "#session-pane .cdash-feed, #session-pane .fd-rail");
    // The picture is the card and the Feed together, so the crop is their union at the card ratio.
    const fb = (await feed.boundingBox())!;
    const cb = (await card.boundingBox())!;
    const left = Math.min(fb.x, cb.x) - 24;
    const right = Math.max(fb.x + fb.width, cb.x + cb.width) + 24;
    const top = Math.min(fb.y, cb.y) - 24;
    const bottom = Math.max(fb.y + fb.height, cb.y + cb.height) + 24;
    let w = right - left;
    let h = bottom - top;
    if (w / h < RATIO) w = h * RATIO; else h = w / RATIO;
    const x = Math.max(0, left + (right - left) / 2 - w / 2);
    const y = Math.max(0, top + (bottom - top) / 2 - h / 2);
    await page.screenshot({ path: path.join(IMG, V166, "feed-rail.png"), clip: { x, y, width: w, height: h } });
  });

  test("0.2.166 a repo group is one row in the new chat picker", async ({ page }) => {
    const proj = (id: string, name: string, p: string) => ({
      id, path: p, name, parent_segment: null, avatar: { kind: "none" }, tokens_7d: 0, live: 0,
      any_automated: false, last_active_at: null, path_exists: true, worktrees: [],
      last_worktree_path: null, last_start_folder_rel: null,
    });
    const projects = [
      proj("p-app", "zng-app", "C:/Projects/zirtue/zng-app"),
      proj("p-api", "zng-api", "C:/Projects/zirtue/zng-api"),
      proj("p-adm", "zng-admin", "C:/Projects/zirtue/zng-admin"),
      proj("p-cnt", "countoff", "C:/Projects/countoff"),
    ];
    const group = {
      id: "g-zirtue", name: "Zirtue", repos: ["p-app", "p-api", "p-adm"], home_repo_id: "p-app", created_at: "t",
      defaults: { preferred_account_id: null, tracker: null, mcp_servers: [], broker_services: null },
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      invoke: {
        get_accounts_setup_prompt_state: { shouldShow: false }, list_project_groups: projects, list_repo_groups: [group],
        project_last_activity_at: 0, count_ai_todos: 0, list_claude_md_scopes: [{ rel_path: "", label: "Repo root", nested: false }],
        list_worktree_details: [], get_settings: {},
      },
    });
    await page.evaluate(() => { void (window as unknown as { __startNewSession: () => Promise<void> }).__startNewSession(); });
    await page.waitForSelector(".pp-group-row");
    await page.waitForTimeout(500);
    const modal = page.locator(".project-picker-modal");
    await only(page, ".project-picker-modal");
    await shoot(page, modal, V166, "project-group", 40);
  });

  test("0.2.166 a question card has an Open preview button", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 700 });
    // A page that cannot be found draws no tile, so the one it names has to exist.
    await mountView(page, {
      invoke: {
        list_previews: [{ id: "pv", slug: "header-variants", version: 1 }],
        get_preview: { html: "<h1>Header variants</h1>" },
        render_preview_doc: "about:blank",
      },
    });
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        questions: [{
          question: "I put the three header variants on one page.\n\nWhich one do you want?",
          header: "Header",
          domain: "ux",
          options: [
            { label: "A: compact", description: "One slim row", badges: ["recommended"] },
            { label: "B: tall", description: "Title above the tabs" },
          ],
          preview_slug: "header-variants",
        }],
        submitLabel: "Submit",
        submitIcon: "ph-paper-plane-right",
        cancelLabel: "Skip",
        onSubmit: () => {},
        onCancel: () => {},
      } as never);
    });
    const card = page.locator(".prompt-card");
    await card.waitFor();
    // The header button became the page tile at the top of the panel; the 0.2.166
    // picture is kept as shipped, so this shoots only when the assets are rebuilt.
    await expect(page.locator(".prompt-qpage")).toBeVisible();
    await page.waitForTimeout(600);
    await only(page, ".prompt-card");
    await shoot(page, card, V166, "question-preview", 24);
  });

  // ---- 0.2.167 ---------------------------------------------------------------------------------
  const V167 = "0.2.167";
  const CWD167 = "C:/Projects/bakery-site";
  const MIN167 = 60_000;
  const ago167 = (ms: number): string => new Date(Date.now() - ms).toISOString();
  const sub167 = (id: string, name: string, pid: number, over: Parameters<typeof sessionInstance>[0] = {}) => sessionInstance({
    session_id: id, name, pid, cwd: CWD167, subchat_of: "main", busy: false, awaiting: null, started_at: ago167(12 * MIN167), ...over,
  });
  const steps167 = (...rows: [string, string][]) => ({ plan: rows.map(([text, status]) => ({ text, status })) as never, state_since: ago167(2 * MIN167) });
  /** Made-up pictures with some content in them, as bare PNG base64. */
  const art167 = (page: Page, palettes: [string, string][], w: number, h: number): Promise<string[]> => page.evaluate(({ palettes, w, h }) => palettes.map(([sky, sun]) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = sun;
    ctx.beginPath();
    ctx.arc(w * 0.72, h * 0.3, h * 0.17, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#14142b";
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h * 0.74);
    ctx.lineTo(w * 0.28, h * 0.46);
    ctx.lineTo(w * 0.47, h * 0.69);
    ctx.lineTo(w * 0.7, h * 0.49);
    ctx.lineTo(w, h * 0.82);
    ctx.lineTo(w, h);
    ctx.fill();
    return c.toDataURL("image/png").split(",")[1]!;
  }), { palettes, w, h });

  async function openPlan167(page: Page): Promise<Locator> {
    const sessions = [
      sessionInstance({ session_id: "main", name: "Bakery website", pid: 101, cwd: CWD167 }),
      sub167("s-build", "Order form part 1 build", 102, { subchat_finished: true, awaiting: "done", started_at: ago167(52 * MIN167), progress: { plan: null, state_since: ago167(30 * MIN167) } }),
      sub167("s-review", "Order form part 2 review", 103, { busy: true, started_at: ago167(21 * MIN167), progress: steps167(["Read the changes", "done"], ["Try the form on a phone", "done"], ["Check the totals", "active"], ["Write the verdict", "pending"]) }),
      sub167("s-menu", "Seasonal menu page", 104, { busy: true, started_at: ago167(8 * MIN167), progress: steps167(["Read", "done"], ["Draw", "active"]) }),
      sub167("s-photos", "Photo gallery", 105, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "Seasonal menu page" } as never }),
    ];
    const preview = { id: "p1", slug: "order-form", title: "Order form", source: "chat", session_id: "s-review", version: 1, created_at: ago167(MIN167), published: null };
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: sessions, get_active_sessions: sessions, list_subchats_on: ["main"],
        load_history_page: { events: [userMsg("add an order form")], oldest_seq: 0, newest_seq: 1, has_more: false },
        load_dashboard_digest: { events: [] }, list_subchat_cards: [], list_session_images: { images: [] },
        list_chat_questions: { questions: [] }, list_done_history: { subs: [], total: 0 },
        get_sub_brief: { brief: { task: "Check the order form", goal: "Orders arrive", done_when: "Totals match", kind: null } },
        list_previews: [preview],
      },
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash-plan");
    await plan.locator(".pf-list").waitFor();
    await expect(plan.locator(".pf-feat")).toHaveCount(3);
    await page.waitForTimeout(800);
    return plan;
  }

  test("0.2.167 the Plan card has Doing and Done and a chat card under the lines", async ({ page }) => {
    const plan = await openPlan167(page);
    await plan.locator('.pf-ti[data-chat="s-review"]').click();
    await expect(plan.locator(".pf-card .pf-steps .cdash-step-l")).toHaveCount(4);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(900);
    await only(page, "#session-pane .cdash-plan");
    await shoot(page, plan, V167, "plan-card", 20);
  });

  test("0.2.167 a Plan line's menu has the latest preview and Pause", async ({ page }) => {
    const plan = await openPlan167(page);
    await plan.locator(".pf-feat .pf-title", { hasText: "Order form" }).click({ button: "right" });
    const menu = page.locator(".pf-line-menu");
    await expect(menu.getByRole("menuitem", { name: "Latest preview" })).toBeVisible();
    await menu.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)).then(() => {}));
    await page.waitForTimeout(400);
    await only(page, "#session-pane .cdash-plan, .pf-line-menu");
    const pb = (await plan.boundingBox())!;
    const mb = (await menu.boundingBox())!;
    await shootUnion(page, [pb, mb], V167, "plan-line-menu", 18);
  });

  test("0.2.167 one message box with attachments inside, a plus menu and Send", async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 700 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [],
        dashboard_list_targets: [], dashboard_snapshot: conductorSnapshot(), dashboard_history: conductorHistory(),
        paste_attachment: "C:/tmp/pasted.png",
      },
    });
    await page.waitForFunction(() => {
      document.querySelector(".view-sessions")?.setAttribute("data-mobile-pane", "chat");
      const pane = document.querySelector<HTMLElement>("#session-pane");
      return !!pane && pane.offsetParent !== null;
    });
    await page.evaluate(async () => {
      const url = "/views/sessions/pending-flow.ts";
      const flow = await import(/* @vite-ignore */ url);
      await flow.launchNewSession(
        document.querySelector<HTMLElement>("#session-pane")!,
        { path: "C:/Projects/bakery-site", name: "Bakery website" },
        { model: "claude-opus-5", effort: "high", accountId: null, autoAccept: true },
      );
    });
    const bar = "#session-pane .session-composer > .composer-row";
    await page.locator(`${bar} .composer-input-wrap`).waitFor();
    const pictures = await art167(page, [["#7c2d12", "#fbbf24"], ["#1e3a8a", "#38bdf8"]], 200, 200);
    await page.locator(`${bar} .composer-file-input`).setInputFiles([
      ...pictures.map((p, i) => ({ name: `shopfront-${i + 1}.png`, mimeType: "image/png", buffer: Buffer.from(p, "base64") })),
      { name: "opening-hours.txt", mimeType: "text/plain", buffer: Buffer.from("Mon to Sat, 7 to 15") },
    ]);
    await expect(page.locator(`${bar} .composer-input-wrap .attachment`)).toHaveCount(3);
    await expect(page.locator(`${bar} .attachment.uploading`)).toHaveCount(0);
    await page.locator(`${bar} .composer-textarea`).fill("Use these photos on the front page");
    await page.waitForTimeout(500);
    await page.locator(`${bar} .composer-plus-up`).click();
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    const row = (await page.locator(bar).boundingBox())!;
    const menu = page.locator(".composer-menu-popover");
    await expect(menu).toBeVisible();
    // Parts of the draft pane set their own visibility, so `only` alone would leave them in.
    await page.addStyleTag({ content: "body * { visibility: hidden !important; } .session-composer > .composer-row, .session-composer > .composer-row *:not([hidden]), .composer-menu-popover, .composer-menu-popover * { visibility: visible !important; } #test-build-banner { display: none !important; }" });
    await shootUnion(page, [row, (await menu.boundingBox())!], V167, "message-box", 16);
  });

  test("0.2.167 right-clicking a picture offers Copy image", async ({ page }) => {
    const session = sessionInstance({ name: "Bakery website", busy: false, awaiting: null });
    const [photo] = await art167(page, [["#7c2d12", "#fbbf24"]], 420, 240);
    const history = [userMsg("here is the new shopfront photo", photo)];
    await page.setViewportSize({ width: 1100, height: 700 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session], local_file_exists: true,
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      },
    });
    await openChat(page, session.session_id);
    const picture = page.locator('#session-pane img[src^="data:image/"]').first();
    await picture.waitFor();
    await page.waitForTimeout(800);
    const ib = (await picture.boundingBox())!;
    await picture.click({ button: "right", position: { x: ib.width * 0.6, y: ib.height * 0.45 } });
    const menu = page.locator(".image-ctx-menu");
    await expect(menu).toContainText("Copy image");
    await page.waitForTimeout(600);
    const mb = (await menu.boundingBox())!;
    // Keep only the picture's own bubble (the nearest painted ancestor) and the menu: the pane's chips would peek in.
    await picture.evaluate((img) => {
      let el: Element = img;
      while (el.parentElement && getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)") el = el.parentElement;
      el.classList.add("wn-keep");
    });
    await page.addStyleTag({ content: "body * { visibility: hidden !important; } .wn-keep, .wn-keep > *, .wn-keep img, .wn-keep p, .image-ctx-menu, .image-ctx-menu * { visibility: visible !important; } #test-build-banner { display: none !important; }" });
    await shootUnion(page, [(await page.locator(".wn-keep").boundingBox())!, mb], V167, "copy-image", 24);
  });

  // ---- 0.2.168 ---------------------------------------------------------------------------------
  const V168 = "0.2.168";
  const CWD168 = "C:/Projects/bakery-site";

  test("0.2.168 a chat can be turned into a main chat", async ({ page }) => {
    const session = sessionInstance({ session_id: "proj", name: "Order form", pid: 101, cwd: CWD168, project_id: "p1" } as never);
    const history = [userMsg("add an order form")];
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session], list_subchats_on: [], list_pending_prompts: [],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        context_status: ctx158, list_slash_commands: [], list_auto_accept: [], confirm_question_rendered: null,
        turn_main_preview: { project_name: "bakery-site", no_project: false, context_pct: 71, forks: true, moved: { subs: 0, remote_subs: 0, cards: 0 }, stays_behind: [], projects: [], projects_root: "C:/Projects" },
      },
    });
    await openChat(page, "proj");
    await page.locator(".session-composer .cc-typing-input").waitFor({ state: "attached" });
    await openPaletteFor(page, "Turn into main chat");
    await paletteRow(page, "Turn into main chat").click();
    const dialog = page.locator("[data-turn-into-main]");
    await expect(dialog.locator("[data-tim-handoff]")).toBeChecked();
    await page.waitForTimeout(700);
    const box = dialog.locator(".modal-card, [role='dialog']").first();
    const card = (await box.count()) ? box : dialog;
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await shoot(page, card, V168, "turn-into-main", 28);
  });

  test("0.2.168 a card names the asking chat and hovering opens its chat card", async ({ page }) => {
    const sessions = [
      sessionInstance({ session_id: "main", name: "Bakery website", pid: 101, cwd: CWD168 }),
      sessionInstance({
        session_id: "sub-a", name: "Order form review", pid: 102, cwd: CWD168, subchat_of: "main", model: "claude-sonnet-4-5", effort: "high", busy: true,
        started_at: new Date(Date.now() - 372_000).toISOString(),
        progress: {
          plan: [{ text: "Read the changes", status: "done" }, { text: "Check the totals", status: "active" }, { text: "Write the verdict", status: "pending" }],
          state_since: new Date(Date.now() - 372_000).toISOString(), last_action: "Reading order-form.ts", last_action_at: new Date(Date.now() - 18_000).toISOString(),
        },
      }),
    ];
    await page.setViewportSize({ width: 1100, height: 760 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: sessions, get_active_sessions: sessions, list_subchats_on: ["main"],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        respond_question: false, confirm_question_rendered: null, list_auto_accept: [], set_auto_accept: null,
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await page.waitForTimeout(800);
    await fireEvent(page, "question-requested", [{
      id: "q-sub", session_id: "sub-a", display_session_id: "main", seq: 1, sub_name: "Order form review",
      questions: [{ question: "Should delivery cost show before checkout?", header: "Delivery", options: [{ label: "Yes, under the total", description: "People see the full price before they start." }, { label: "No, at checkout", description: "The order form stays shorter." }, { label: "Only for far addresses", description: "Free nearby, a price line for the rest." }] }],
    }]);
    const card = page.locator(".prompt-card");
    const chip = card.locator(".prompt-card__header .prompt-from--sub");
    await expect(chip).toHaveText("Order form review");
    await page.waitForTimeout(800);
    await chip.hover();
    const hover = page.locator(".sx-hover-card");
    await expect(hover).toBeVisible();
    await page.waitForTimeout(600);
    await only(page, ".prompt-card, .sx-hover-card");
    await shootUnion(page, [(await card.boundingBox())!, (await hover.boundingBox())!], V168, "chat-by-name", 20);
  });

  test("0.2.168 the Plan card opens on Done while nothing is running", async ({ page }) => {
    const finished = (id: string, name: string, pid: number, min: number) =>
      sub159(id, name, pid, { subchat_finished: true, awaiting: "done", started_at: ago159((min + 30) * MIN159), progress: { plan: null, state_since: ago159(min * MIN159) } });
    const fin = (subId: string, min: number, verdict: string) => ({
      id: `f-${subId}`, ts: NOW159 - min * MIN159, parent_id: "main", kind: "finish", sub_id: subId, sub_name: subId, round: 1, model: "sonnet", effort: "high",
      verdict, tone: "good", text: "Text.", points: [], done: [], not_done: [], waiting_on: [], your_move: [], facts: null, sum: null, set_key: null,
    });
    const rows = [chat159("main", "CV redesign", 101), finished("f1", "Header build", 111, 5), finished("f2", "Invite modal", 112, 20), finished("f3", "Footer links", 113, 45)];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({
        list_instances: rows, get_active_sessions: rows, list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] },
        list_subchat_cards: [fin("f1", 5, "Header built"), fin("f2", 20, "Modal done"), fin("f3", 45, "Links fixed")],
      }),
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash .cdash-plan");
    await expect(plan.locator(".pf-sec .pf-sec-w")).toHaveText(["Today"]);
    await expect(plan.locator(".pf-feat.is-done")).toHaveCount(3);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(900);
    await only(page, "#session-pane .cdash-plan");
    await shoot(page, plan, V168, "plan-opens-done", 24);
  });

  test.describe("0.2.168 phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

    test("0.2.168 a main chat on the phone is three pages", async ({ page }) => {
      const chat = (id: string, name: string, pid: number, over: Record<string, unknown> = {}) =>
        sessionInstance({ session_id: id, name, pid, cwd: CWD168, project_id: "p-b", awaiting: "done", ...over } as never);
      const since = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
      const sub = (id: string, name: string, pid: number, min: number, over: Record<string, unknown>) =>
        chat(id, name, pid, { subchat_of: "main", awaiting: null, started_at: since(min), progress: { plan: PLAN159, state_since: since(2) }, ...over });
      const rows = [
        chat("main", "Bakery website", 201), chat("b", "Menu page", 202),
        sub("s", "Order form build", 203, 12, { busy: true }), sub("t", "Photo gallery", 204, 7, { busy: true }), sub("u", "Opening hours", 205, 3, { awaiting: "question" }),
      ];
      const history = [
        userMsg("can customers order from the site?"),
        ...tool158("mcp__cc_conductor__send_message", { kind: "answer", verdict: "Not yet", tone: "good", text: "The order form is being built now." }, "a1"),
        userMsg("build it, and ask me about delivery"),
        ...tool158("mcp__cc_conductor__write_plan", { steps: [{ text: "Build the order form", status: "active" }, { text: "Try it on a phone", status: "pending" }] }, "a2"),
        ...tool158("mcp__cc_conductor__send_message", { kind: "blocker", verdict: "Needs the delivery price", tone: "bad", text: "Tell me what delivery costs." }, "a3"),
      ];
      await mountViewPhone(page, {
        view: "sessions",
        invoke: {
          ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"],
          get_project_icon: null, get_project_tech: null,
          load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        },
      });
      await openChat(page, "main");
      const pane = page.locator("#session-pane");
      await pane.locator(".cdp-tabs").waitFor();
      await pane.locator('.cdp-col[data-page="1"] .cdash-strip-text').waitFor();
      await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
      const shots: string[] = [];
      for (const i of [0, 1, 2]) {
        await pane.locator(`.cdp-tab[data-page="${i}"]`).tap();
        await expect.poll(() => pane.locator(".cdp-scroller").evaluate((el) => Math.round((el.scrollLeft / el.clientWidth) * 100) / 100)).toBe(i);
        await page.waitForTimeout(900);
        shots.push((await page.screenshot()).toString("base64"));
      }
      // Three real screens side by side: one phone shot alone cannot show that there are three pages.
      await page.setViewportSize({ width: 1360, height: 850 });
      await page.setContent(`<meta name="viewport" content="width=1360"><body style="margin:0;height:850px;background:#05060a;display:flex;gap:40px;align-items:center;justify-content:center">${shots.map((s) => `<img src="data:image/png;base64,${s}" style="width:390px;height:800px;border-radius:18px;outline:1px solid #2a2d3a">`).join("")}</body>`);
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(IMG, V168, "phone-pages.png"), clip: { x: 0, y: 0, width: 1360, height: 850 } });
    });

    test("0.2.168 messages that failed on the phone each keep a Retry", async ({ page }) => {
      const session = sessionInstance({ session_id: "phone-chat", name: "Menu page", pid: 101, cwd: CWD168, busy: false, awaiting: null } as never);
      const history = [userMsg("what is left on the menu page?")];
      await page.route("**/api/sessions/*/send", (route) => route.fulfill({ status: 500, json: { message: "daemon client not connected" } }));
      await mountViewPhone(page, {
        view: "sessions",
        invoke: {
          ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session],
          get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
          load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
          context_status: ctx158, list_slash_commands: [], list_auto_accept: [], set_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" }, clear_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" }, set_held_messages: { updated_at: "2026-11-06T00:00:00.000Z" },
        },
      });
      await openChat(page, "phone-chat");
      const input = page.locator("#session-pane .session-composer textarea").first();
      await input.waitFor();
      for (const text of ["add the sourdough price", "then publish the page"]) {
        await input.fill(text);
        await page.locator("#session-pane .session-composer .composer-send").first().tap();
        await page.waitForTimeout(700);
      }
      await expect(page.locator("#session-pane .msg.user.send-failed")).toHaveCount(2);
      await page.waitForTimeout(700);
      await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
      // The token footers and the earlier message would be cut by the crop.
      await page.addStyleTag({ content: "body * { visibility: hidden !important; } .msg.user.send-failed, .msg.user.send-failed *:not([hidden]) { visibility: visible !important; }" });
      const bubbles = page.locator("#session-pane .msg.user.send-failed");
      const a = (await bubbles.first().boundingBox())!;
      const b = (await bubbles.last().boundingBox())!;
      const w = Math.min(390, (b.y + b.height - a.y + 32) * RATIO), h = w / RATIO;
      const x = Math.max(0, Math.min(390 - w, Math.max(a.x + a.width, b.x + b.width) + 16 - w));
      await page.screenshot({ path: path.join(IMG, V168, "phone-retry.png"), clip: { x, y: Math.max(0, (a.y + b.y + b.height) / 2 - h / 2), width: w, height: h } });
    });
  });

  test("0.2.168 the offload switch covers research and test subs", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 900 });
    await mountView(page, { view: "settings-remote-access", invoke: { get_settings: { theme: "void" }, save_settings: null } });
    await page.locator(".view-settings-remote-access").waitFor();
    const row = page.locator(".kit-row", { has: page.locator("#chatDefaultsOffload") });
    await expect(row).toContainText("Offload research and test subs");
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(600);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await shoot(page, row, V168, "offload-switch", 8);
  });

  test("0.2.168 a resolved subchat message stays in the Feed", async ({ page }) => {
    const session = sessionInstance({ session_id: "main", name: "Bakery website", pid: 101, cwd: CWD168 });
    // Each of one sub's earlier blockers is resolved by its next one; only the newest stands.
    const blocker = (id: string, min: number, verdict: string, text: string) => ({
      id, ts: NOW159 - min * MIN159, parent_id: "main", kind: "blocker", sub_id: "sub-orders", sub_name: "Order form", round: null,
      verdict, tone: "neutral", text, points: [], done: [], not_done: [], waiting_on: [], your_move: [], facts: null, sum: null, set_key: null,
    });
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: [userMsg("get the order form working")], oldest_seq: 0, newest_seq: 1, has_more: false },
        list_subchat_cards: [
          blocker("a", 42, "The mail password is missing", "The form cannot send until the password is saved."),
          blocker("b", 23, "Which inbox gets the orders?", "The old site and the flyer name two different ones."),
          blocker("c", 4, "The test order never arrived", "It left the form, but the shop inbox stayed empty."),
        ],
        load_dashboard_digest: { events: [], continues_from: null },
      },
    });
    await installFeedMarks(page);
    await openChat(page, "main");
    const feed = page.locator("#session-pane .cdash .cdash-feed");
    await expect(feed.locator(".fd-row")).toHaveCount(3);
    await expect(feed.locator(".fd-row.is-resolved")).toHaveCount(2);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(900);
    await only(page, "#session-pane .cdash-feed");
    await shoot(page, feed, V168, "feed-resolved", 24);
  });

  // ---- 0.2.169 ---------------------------------------------------------------------------------
  const V169 = "0.2.169";
  const NO_BANNER = "#test-build-banner { display: none !important; }";

  /** The harness skips boot's theme paint, so paint the default dark. */
  const dark = (page: Page) => page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: "void", mode: "dark" }));

  /** Like `only`, for surfaces behind which something sets its own visibility. */
  const alone = (page: Page, selectors: string[]) =>
    page.addStyleTag({ content: `body * { visibility: hidden !important; } ${selectors.map((x) => `${x}, ${x} *:not([hidden])`).join(", ")} { visibility: visible !important; } ${NO_BANNER}` });

  /** Real phone screens side by side on a 16:10 sheet. */
  async function phones169(page: Page, shots: string[], name: string): Promise<void> {
    await page.setViewportSize({ width: 1360, height: 850 });
    await page.setContent(`<meta name="viewport" content="width=1360"><body style="margin:0;height:850px;background:#05060a;display:flex;gap:80px;align-items:center;justify-content:center">${shots.map((s) => `<img src="data:image/png;base64,${s}" style="width:390px;height:800px;border-radius:18px;outline:1px solid #2a2d3a">`).join("")}</body>`);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(IMG, V169, `${name}.png`), clip: { x: 0, y: 0, width: 1360, height: 850 } });
  }

  test("0.2.169 the reply is the first slide of its question card", async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 640 });
    await mountView(page);
    await dark(page);
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        id: "p1",
        reply: { text: "## The order form is built\n\nIt works on the phone and sends to the shop inbox. One thing is left open: **delivery**.\n\n- Nearby addresses cost nothing today\n- Far ones have no price on the site yet\n- People first see the total at checkout\n\nNothing is published until you pick." },
        questions: [{ question: "Should delivery cost show before checkout?", options: [{ label: "Yes" }, { label: "No" }] }],
        submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip", onSubmit: () => {}, onCancel: () => {},
      });
    });
    const card = page.locator(".prompt-card");
    await expect(page.locator(".prompt-panel.is-active")).toHaveAttribute("data-panel", "-1");
    await page.waitForTimeout(900);
    await alone(page, [".prompt-card"]);
    await shoot(page, card, V169, "reply-slide", 16);
  });

  test("0.2.169 model and effort are one row of buttons each", async ({ page }) => {
    const session = sessionInstance({ session_id: "main", name: "Bakery website", pid: 101, cwd: CWD168, model: "claude-opus-5-5", effort: "high", busy: false, awaiting: null, account_id: "acc-1" } as never);
    const history = [userMsg("what is left on the menu page?")];
    await page.setViewportSize({ width: 1000, height: 640 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session],
        get_settings: { theme: "void", statuslineRowsV2Applied: true },
        list_accounts: [acc("acc-1", "Personal", "#8b5cf6", "user", "subscription")],
        session_live_cwd: CWD168, get_git_info: { branch: "master", repo: "bakery-site", ahead: 2, behind: 0, sha: "abc1234", insertions: null, deletions: null },
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        context_status: ctx158, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await dark(page);
    await openChat(page, "main");
    const chip = page.locator("#session-pane .sb-model-effort-btn");
    await chip.click();
    const popover = page.locator(".sb-model-effort-popover");
    await expect(popover.locator(".sb-me-seg").first()).toBeVisible();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(700);
    await alone(page, [".sb-model-effort-popover", "#session-pane .sb-model-effort-btn", "#session-pane .sb-account-btn"]);
    await shootUnion(page, [(await popover.boundingBox())!, (await chip.boundingBox())!], V169, "model-effort", 18);
  });

  test("0.2.169 chats read as plain chats", async ({ page }) => {
    const session = sessionInstance({ session_id: "main", name: "Bakery website", pid: 101, cwd: CWD168, busy: false, awaiting: null } as never);
    const said = (text: string) => ({ type: "assistant_message", content: [{ type: "text", text }], streaming: false, timestamp: 0 });
    const history = [
      userMsg("where does the order button go?"),
      said("In the header, right of the opening hours. The menu there already links to the phone number, so **Order** can sit next to it."),
      userMsg("good, add it"),
      said("It is in, next to the phone number."),
      ...tool158("mcp__cc_conductor__send_message", { kind: "do_this", verdict: "Send one test order", text: "I cannot read the shop inbox, so check that it arrives." }, "s1"),
    ];
    await page.setViewportSize({ width: 820, height: 640 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      },
    });
    await dark(page);
    await openChat(page, "main");
    const messages = page.locator("#session-pane .session-messages");
    await expect(messages.locator(".mc-root")).toBeVisible();
    await page.waitForTimeout(900);
    await only(page, "#session-pane .session-messages");
    const first = (await messages.locator(".msg.user").first().boundingBox())!;
    const last = (await messages.locator(".mc-root .mc-card").boundingBox())!;
    const pane = (await messages.boundingBox())!;
    await shootUnion(page, [{ x: pane.x, y: first.y, width: pane.width, height: last.y + last.height - first.y }], V169, "plain-chat", 12);
  });

  test("0.2.169 a main chat hands each job to a subchat", async ({ page }) => {
    const rows = [
      chat159("main", "Bakery website", 101),
      sub159("sub-form", "Order form", 102, { busy: true, progress: { plan: PLAN159 as never, state_since: ago159(2 * MIN159) } }),
      sub159("sub-photos", "Photo gallery", 103, { busy: true, started_at: ago159(7 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } }),
      sub159("sub-hours", "Opening hours", 104, { busy: true, started_at: ago159(3 * MIN159), progress: { plan: PLAN159 as never, state_since: ago159(MIN159) } }),
    ];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1040, height: 700 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({
        list_instances: rows, get_active_sessions: rows, list_subchat_cards: [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] },
        load_history_page: {
          events: [userMsg("add an order form, a photo gallery and the new opening hours"), ...tool158("mcp__cc_conductor__send_message", { kind: "answer", verdict: "Three subchats started", text: "One for each job. You can keep typing here." }, "s1")],
          oldest_seq: 0, newest_seq: 3, has_more: false,
        },
      }),
    });
    await dark(page);
    await openChat(page, "main");
    await expect(page.locator("#session-pane .cdash-plan .pf-feat")).toHaveCount(3);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(900);
    await only(page, "#session-pane");
    const dash = (await page.locator("#session-pane .cdash").boundingBox())!;
    await page.screenshot({ path: path.join(IMG, V169, "subs-by-themselves.png"), clip: { x: dash.x, y: dash.y, width: dash.width, height: dash.width / RATIO } });
  });

  test("0.2.169 the Plan card shows what waits on what", async ({ page }) => {
    const sub = (id: string, name: string, pid: number, minutes: number, over: Record<string, unknown>) =>
      sub159(id, name, pid, { started_at: ago159(minutes * MIN159), ...over } as Over159);
    const waits = (extra: Record<string, unknown>) => ({ plan: null, state_since: null, ...extra });
    const rows = [
      chat159("main", "Bakery website", 101),
      sub("sub-form", "Order form", 102, 14, { busy: true, progress: waits({}) }),
      sub("sub-photos", "Photo gallery", 103, 8, { busy: true, progress: waits({}) }),
      sub("sub-mail", "Order emails", 104, 12, { progress: waits({ declared_wait: "Order form", declared_wait_on: "sub-form" }) }),
      sub("sub-publish", "Publish the site", 105, 0, { started_at: null, progress: waits({ waiting_for: "waiting for Order emails", waits_on: ["sub-mail"] }) }),
    ];
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: dash159({ list_instances: rows, get_active_sessions: rows, list_subchat_cards: [], list_done_history: { subs: [], total: 0 }, list_chat_questions: { questions: [] }, load_dashboard_digest: { events: [] } }),
    });
    await dark(page);
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash-plan");
    await plan.locator(".pf-feat", { has: page.locator(".pf-title", { hasText: "Order emails" }) }).locator(".pf-wait").hover();
    await expect(plan.locator(".pf-feat.is-lit")).toHaveCount(1);
    await page.waitForTimeout(900);
    await only(page, "#session-pane .cdash-plan");
    await shoot(page, plan, V169, "plan-waits", 20);
  });

  test("0.2.169 putting a main chat away asks first", async ({ page }) => {
    const rows = [
      chat159("main", "Bakery website", 101, { cwd: CWD168 }),
      sub159("sub-form", "Order form", 102, { cwd: CWD168, busy: true }),
      sub159("sub-photos", "Photo gallery", 103, { cwd: CWD168, busy: true }),
    ];
    await page.setViewportSize({ width: 900, height: 600 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"],
        list_projects: [{ id: "p1", path: CWD168, name: "bakery-site", main_chat_id: "main" }],
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        list_slash_commands: [], list_auto_accept: [], confirm_question_rendered: null, clear_session: true, cancel_turn: null,
      },
    });
    await dark(page);
    await openChat(page, "main");
    await expect(page.locator("#session-pane .session-header .title")).toHaveText("bakery-site");
    await page.waitForTimeout(500);
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("Control+w");
    const title = page.locator(".app-confirm-title");
    await expect(title).toHaveText("Put away bakery-site's main chat?");
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: NO_BANNER });
    const card = title.locator("xpath=ancestor::*[parent::*[contains(@class,'app-confirm-overlay')]]");
    await shoot(page, card, V169, "put-away-asks", 28);
  });

  test.describe("0.2.169 phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

    test("0.2.169 the phone's chat sheet and bottom bar", async ({ page }) => {
      const chat = (id: string, name: string, pid: number) =>
        sessionInstance({ session_id: id, name, pid, model: "claude-opus-5-5", cwd: CWD168, project_id: "p-b", account_id: "acc-1", busy: false, awaiting: "done" } as never);
      const rows = [chat("a", "Order form", 101), chat("b", "Menu page", 102), chat("c", "Photo gallery", 103)];
      const history = [userMsg("what is left on the order form?"), assistantMsg("Only the delivery price. Everything else works on the phone.")];
      await mountViewPhone(page, {
        view: "sessions",
        invoke: {
          ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows,
          get_project_icon: null, get_project_tech: null,
          list_accounts: [{ id: "acc-1", label: "personal", icon: "user", colour: "#8b5cf6", kind: "subscription" }],
          get_git_info: { branch: "master", repo: "bakery-site", ahead: 3, behind: 0, sha: "abc1234", insertions: null, deletions: null },
          context_status: { pct_used: 34, occupancy: 68000, window: 200000, window_known: true },
          load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        },
      });
      await openChat(page, "a");
      await page.locator("#session-pane .session-composer textarea").waitFor();
      await page.addStyleTag({ content: NO_BANNER });
      await page.locator("#viewMoreBtn").tap();
      await expect(page.locator('.msheet[data-state="open"]')).toBeVisible();
      await expect.poll(() => page.locator(".msheet").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--msheet-at"))).toBe("1");
      await page.waitForTimeout(600);
      const sheet = (await page.screenshot()).toString("base64");
      // A fresh load: closing the sheet by hand is not what this picture is about.
      await page.reload();
      await openChat(page, "a");
      await page.locator("#session-pane .session-composer textarea").waitFor();
      await page.addStyleTag({ content: NO_BANNER });
      await page.locator("#sessions-list li[data-heads-fan]").tap();
      await expect(page.locator(".heads-bar.is-open")).toBeVisible();
      await expect(page.locator("#sessions-list li.row-exiting, #sessions-list li.row-entering")).toHaveCount(0);
      await page.waitForTimeout(900);
      const bar = (await page.screenshot()).toString("base64");
      await phones169(page, [sheet, bar], "phone-sheet-bar");
    });

    test("0.2.169 a waiting question on the phone", async ({ page }) => {
      await mountView(page);
      await dark(page);
      await page.evaluate(async () => {
        const mod = await import("/views/sessions/permission-modal/question-ui.ts");
        const row = (label: string, price: string) => `<div style="display:flex;justify-content:space-between;gap:40px;min-width:200px;padding:5px 0"><span>${label}</span><b>${price}</b></div>`;
        mod.renderQuestionUI({
          id: "p1",
          questions: [{
            question: "Is this the order summary you want?", header: "Order", preview: `<div style="padding:14px 18px;background:var(--color-surface);color:var(--color-text);font-size:14px">${row("Sourdough", "4.50")}${row("Rye loaf", "3.80")}${row("Delivery", "2.00")}</div>`,
            options: [{ label: "Yes, keep it", description: "Publish it as shown." }, { label: "Change something", description: "Say what in the box." }],
          }],
          submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip", onSubmit: () => {}, onCancel: () => {},
        });
      });
      const card = page.locator(".prompt-card");
      await expect(page.frameLocator(".prompt-panel.is-active .prompt-qpic__frame").getByText("Sourdough")).toBeVisible();
      await page.waitForTimeout(900);
      await alone(page, [".prompt-card"]);
      await expect(card).toBeInViewport();
      await phones169(page, [(await page.screenshot()).toString("base64")], "phone-question");
    });
  });

  // ---- 0.2.170 ---------------------------------------------------------------------------------
  const V170 = "0.2.170";
const V171 = "0.2.171";
  const whenDone170 = (over: Record<string, unknown>) => ({
    action: "sleep", phase: "watching", countdown_remaining_secs: null, waiting_on: [], gave_up_reason: null, snoozed_until_unix_ms: null, ...over,
  });

  test("0.2.170 the sleep pill counts down and opens the postpone card", async ({ page }) => {
    await page.clock.setFixedTime(NOW159);
    await page.setViewportSize({ width: 900, height: 600 });
    await mountView(page, {
      view: "sessions",
      invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [], get_when_done_state: whenDone170({ snoozed_until_unix_ms: NOW159 + 24 * MIN159 + 10_000 }) },
    });
    await dark(page);
    const chip = page.locator("#when-done-chip-host");
    await expect(chip).toContainText("24:10 until sleep");
    await chip.locator("[data-when-done-chip]").click();
    const pop = page.locator(".when-done-popover");
    await expect(pop.locator(".wd-card-btn:visible")).toHaveText(["+30 min", "Pick time", "Don't sleep"]);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(600);
    await alone(page, ["#when-done-chip-host", ".when-done-popover"]);
    await shootUnion(page, [(await chip.boundingBox())!, (await pop.boundingBox())!], V170, "sleep-countdown", 16);
  });

  test("0.2.170 the question card's top", async ({ page }) => {
    const jobs: Record<string, string> = { main: "Main chat", s1: "Order form", s2: "Photo gallery" };
    const ids = Object.keys(jobs);
    const sessions = ids.map((id, i) =>
      sessionInstance({ session_id: id, name: jobs[id]!, pid: 100 + i, cwd: CWD168, ...(id === "main" ? {} : { subchat_of: "main" }) }));
    const topics = [
      "Which pages go live first?", "Should prices show on the menu?", "Where does the order button go?", "Do you want a photo on the front page?",
      "Which opening hours are right?", "Should delivery cost show early?", "Which inbox gets the orders?", "Keep the old logo?",
      "Add a map to the contact page?", "Which language comes first?", "Show allergens on each item?", "Publish tonight?",
    ];
    const asks = ids.map((id, i) => ({
      id: `p-${id}`, session_id: id, seq: i + 1, ...(id === "main" ? {} : { display_session_id: "main", sub_name: jobs[id], sub_task: "A job" }),
      questions: (id === "main" ? topics : topics.slice(0, 1)).map((question) => ({
        question, domain: "ux", options: [{ label: "Yes", description: "Do it this way." }, { label: "No", description: "Leave it as it is." }],
      })),
    }));
    await page.setViewportSize({ width: 820, height: 700 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: sessions, get_active_sessions: sessions, list_subchats_on: ["main"],
        list_pending_prompts: asks.map((p) => ({ id: p.id, event: "question-requested", durable: true, payload: p })),
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        confirm_question_rendered: null,
      },
    });
    await dark(page);
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(page.locator(".prompt-asker")).toHaveCount(3);
    const card = page.locator(".prompt-card");
    // The main chat's tab holds the twelve questions.
    await page.locator(".prompt-asker", { hasText: "Main chat" }).click();
    await expect(card.locator(".prompt-num")).toBeVisible();
    for (const panel of [0, 1]) {
      await card.locator(`.prompt-panel[data-panel="${panel}"] .prompt-q__opts label`).first().click();
      await expect(card.locator(".prompt-panel.is-active")).toHaveAttribute("data-panel", String(panel + 1));
    }
    await expect(card.locator(".prompt-num")).toContainText("3");
    await page.waitForTimeout(500);
    await card.locator(".prompt-num").click();
    await expect(card.locator(".prompt-menu__row").first()).toBeVisible();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(700);
    await alone(page, [".prompt-askers-wrap", ".prompt-card"]);
    await shootUnion(page, [(await page.locator(".prompt-askers-wrap").boundingBox())!, (await card.boundingBox())!], V170, "question-top", 12);
  });

  test("0.2.170 open chats by project", async ({ page }) => {
    const sub = (id: string, name: string, pid: number) => chat159("main", name, pid, { session_id: id, cwd: CWD168, subchat_of: "main", busy: true, awaiting: null });
    const rows = [
      chat159("main", "Planning", 101, { cwd: CWD168, busy: true, awaiting: null }),
      sub("a", "Order form", 102),
      sub("b", "Photo gallery", 103),
      sessionInstance({ session_id: "solo", name: "Fix the login test", pid: 104, project_id: "p2", cwd: "C:/Projects/cv-site", busy: true, awaiting: null }),
    ];
    await page.setViewportSize({ width: 900, height: 600 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"],
        list_projects: [{ id: "p1", path: CWD168, name: "bakery-site", main_chat_id: "main" }],
        get_sub_brief: { brief: null },
        get_when_done_state: whenDone170({ action: "shutdown", waiting_on: ["main", "a", "b", "solo"] }),
      },
    });
    await dark(page);
    const count = page.locator("[data-when-done-count]");
    await expect(count).toHaveText("4 chats");
    await count.click();
    const list = page.locator(".cbp-popover");
    await expect(list.locator(".cbp-project .cbp-name")).toHaveText(["bakery-site", "cv-site"]);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(600);
    await alone(page, ["#when-done-chip-host", ".cbp-popover"]);
    await shootUnion(page, [(await page.locator("#when-done-chip-host").boundingBox())!, (await list.boundingBox())!], V170, "chats-by-project", 16);
  });

  test("0.2.170 answer while looking at a preview", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 });
    await mountView(page);
    await dark(page);
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      const header = (bg: string, align: string, button: string) =>
        `<div style="min-height:340px;display:flex;flex-direction:column;justify-content:center;align-items:${align};gap:16px;padding:40px;background:${bg};color:#fff;font-family:sans-serif"><div style="font-size:44px;font-weight:700">Corner Bakery</div><div style="font-size:20px;opacity:0.85">Fresh bread from 7 every morning</div><div style="padding:12px 28px;border-radius:999px;background:#fff;color:#1f2937;font-size:18px;font-weight:600">${button}</div></div>`;
      mod.renderQuestionUI({
        id: "p1",
        questions: [{
          question: "Which front page do you like?", header: "Front page", domain: "ux", multiSelect: true,
          options: [
            { label: "Warm", preview: header("#9a3412", "center", "Order now") },
            { label: "Calm", preview: header("#14532d", "flex-start", "See the menu") },
            { label: "Night", preview: header("#1e1b4b", "flex-end", "Order now") },
          ],
        }],
        supportsExtras: true, submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip", onSubmit: () => {}, onCancel: () => {},
      });
    });
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    const view = page.locator(".auq-fs");
    await expect(view).toBeVisible();
    await view.locator('[data-fs-tick="0"]').click();
    await expect(view.locator('[data-fs-tick="0"]')).toHaveAttribute("aria-pressed", "true");
    await view.locator(".composer-textarea").fill("This one, with the green from the second");
    await expect(page.frameLocator(".auq-fs .auq-fs__frame").getByText("Corner Bakery")).toBeVisible();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(900);
    await page.addStyleTag({ content: NO_BANNER });
    await page.screenshot({ path: path.join(IMG, V170, "preview-answer.png") });
  });

  test("0.2.170 name your browser profiles", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 900 });
    await mountView(page, {
      view: "settings-browser",
      invoke: {
        get_settings: {
          theme: "void", claudeBrowserEnabled: true, claudeBrowserMode: "mine", claudeBrowserMineApp: "brave",
          claudeBrowserMineProfile: "Profile 1", claudeBrowserNames: { "brave/Profile 8": "Brave Work" },
        },
        browser_status: {
          running: false,
          extensionDir: "C:/app/browser-extension",
          browsers: [
            { id: "brave/Profile 1", app: "brave", name: "Brave Personal", browserName: "Brave Personal", connected: true },
            { id: "brave/Profile 8", app: "brave", name: "Brave Work", browserName: "Brave Work", connected: true },
          ],
        },
      },
    });
    await dark(page);
    await page.locator(".cd-browser").nth(1).waitFor();
    await page.waitForTimeout(600);
    await page.addStyleTag({ content: NO_BANNER });
    await shootUnion(page, [
      (await page.locator(".cd-browser").first().boundingBox())!,
      (await page.locator("#chatDefaultsBrowserDefault").boundingBox())!,
    ], V170, "browser-profiles", 16);
  });

  test("0.2.171 the chat sheet", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    const sess = sessionInstance({ busy: false, awaiting: null });
    const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
    const reply = (id: string, verdict: string, text: string) => [
      { type: "tool_use", tool_name: "mcp__cc_conductor__send_message", input: { kind: "report", verdict, tone: "good", text }, id, timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
    ];
    const events = [user("add the due date to each card"), ...reply("r1", "Due dates are in", "Each card shows its due date."), user("and sort the list by it"), ...reply("r2", "Sorted by due date", "Soonest first, no due date last."), user("now check the tests still pass")];
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess],
        get_active_sessions: [sess],
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await openChat(page, sess.session_id);
    await page.locator("#session-pane .session-composer").first().waitFor();
    await page.locator("#session-pane .cs-ib").click();
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: NO_BANNER });
    await shootUnion(page, [
      (await page.locator("#session-pane .cs-panel").boundingBox())!,
      (await page.locator("#session-pane .composer-shell .composer-row").boundingBox())!,
    ], V171, "chat-sheet", 16);
  });

  test("0.2.171 the status icon", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    const sess = sessionInstance({ busy: true, awaiting: null });
    const events = [
      { type: "user_message", content: [{ type: "text", text: "add the due date to each card" }], timestamp: Date.now() - 42_000 },
      { type: "tool_use", tool_name: "Edit", input: { file_path: "C:/repo/src/cards/due-date.ts", old_string: "a", new_string: "b" }, id: "live", timestamp: Date.now() - 40_000, parent_tool_use_id: null },
    ];
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess],
        get_active_sessions: [sess],
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await openChat(page, sess.session_id);
    await page.locator("#session-pane .session-composer").first().waitFor();
    await page.waitForTimeout(500);
    await page.locator("#session-pane .cs-ib").hover();
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: NO_BANNER });
    await shootUnion(page, [
      (await page.locator("#session-pane .cs-tip").boundingBox())!,
      (await page.locator("#session-pane .composer-shell .composer-row").boundingBox())!,
    ], V171, "status-icon", 60);
  });

  // The Feed as living topic cards (PLAN-topic-cards.md): one card per topic with a kind mark, a small chart
  // on the right that opens under the body, and the right-click menu.
  const feedShots = async (page: Page): Promise<void> => {
    await page.setViewportSize({ width: 1100, height: 760 });
    const sess = sessionInstance({ busy: false, awaiting: null });
    const send = "mcp__cc_conductor__send_message";
    const at = Date.now();
    let n = 0;
    const card = (input: Record<string, unknown>, t: number) => [
      { type: "tool_use", tool_name: send, input, id: `c${++n}`, timestamp: t, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: `c${n}`, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: t },
    ];
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const events = [
      { type: "user_message", content: [{ type: "text", text: "how did the week go?" }], timestamp: at - 600_000 },
      ...card({ kind: "answer", verdict: "Thursday was the busiest", text: "Most chats ran on Thursday.", visuals: [{ type: "bar", title: "Chats per day", data: [4, 6, 5, 11, 7, 2, 3].map((value, i) => ({ label: days[i]!, value })) }] }, at - 500_000),
      ...card({ kind: "do_this", verdict: "Add the new key to your settings", text: "Only you can paste it, the file is on your PC." }, at - 300_000),
      ...card({ kind: "report", verdict: "Cards update in place", tone: "good", text: "The Feed now keeps one card per topic." }, at - 120_000),
    ];
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess],
        get_active_sessions: [sess],
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await installFeedMarks(page, {});
    await openChat(page, sess.session_id);
    await page.locator("#session-pane .cdash-feed .fd-row").first().waitFor();
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: NO_BANNER });
  };

  test("0.2.171 the Feed is living cards", async ({ page }) => {
    await feedShots(page);
    await shoot(page, page.locator("#session-pane .cdash-feed .fd-list"), V171, "feed-cards", 40);
  });

  test("0.2.171 a card's chart opens under it", async ({ page }) => {
    await feedShots(page);
    const row = page.locator('#session-pane .cdash-feed .fd-row[data-kind="answer"]');
    await row.locator(".fd-vis-t").click();
    await page.waitForTimeout(700);
    await shoot(page, row, V171, "feed-chart", 40);
  });

  test("0.2.171 a card's menu and the History tab", async ({ page }) => {
    await feedShots(page);
    const row = page.locator('#session-pane .cdash-feed .fd-row[data-kind="report"]');
    await row.click({ button: "right" });
    await page.waitForTimeout(500);
    const menu = page.locator(".fd-menu").first();
    await shootUnion(page, [(await row.boundingBox())!, (await menu.boundingBox())!, (await page.locator("#session-pane .cdash-feed .fd-tabs").boundingBox())!], V171, "feed-menu", 24);
  });

  test("0.2.171 a pinned card sits under its own header", async ({ page }) => {
    await feedShots(page);
    const row = page.locator('#session-pane .cdash-feed .fd-row[data-kind="report"]');
    await row.click({ button: "right" });
    await page.locator('.fd-menu-item[data-id="pin"]').click();
    await page.waitForTimeout(700);
    await shoot(page, page.locator("#session-pane .cdash-feed .fd-list"), V171, "feed-pinned", 40);
  });

  test("0.2.171 History with its Filter row open", async ({ page }) => {
    await feedShots(page);
    const row = page.locator('#session-pane .cdash-feed .fd-row[data-kind="report"]');
    await row.click({ button: "right" });
    await page.locator('.fd-menu-item[data-id="dismiss"]').click();
    await page.waitForTimeout(500);
    await page.locator('#session-pane .cdash-feed .fd-tab[data-tab="history"]').click();
    await page.waitForTimeout(500);
    await page.locator("#session-pane .cdash-feed .fd-hf-btn").click();
    await page.waitForTimeout(600);
    await shoot(page, page.locator("#session-pane .cdash-feed"), V171, "feed-history-filter", 24);
  });

  test("0.2.172 a Feed card has Reply and Close", async ({ page }) => {
    await feedShots(page);
    const row = page.locator('#session-pane .cdash-feed .fd-row[data-kind="report"]');
    await row.hover();
    await page.waitForTimeout(500);
    await expect(row.locator(".fd-acts")).toBeVisible();
    await shoot(page, page.locator("#session-pane .cdash-feed .fd-list"), "0.2.172", "feed-reply-close", 40);
  });

  test("0.2.172 History is calmer", async ({ page }) => {
    await feedShots(page);
    // Every card put away, so History holds a few lines to read at its smaller type.
    while (await page.locator("#session-pane .cdash-feed .fd-row").count() > 0) {
      await page.locator("#session-pane .cdash-feed .fd-row").first().click({ button: "right" });
      await page.locator('.fd-menu-item[data-id="dismiss"]').click();
      await page.waitForTimeout(400);
    }
    await page.locator('#session-pane .cdash-feed .fd-tab[data-tab="history"]').click();
    await page.waitForTimeout(600);
    await shoot(page, page.locator("#session-pane .cdash-feed"), "0.2.172", "history-calmer", 24);
  });

  test("0.2.172 the activity icon and its two-row tip", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    const sess = sessionInstance({ busy: true, awaiting: null });
    const events = [
      { type: "user_message", content: [{ type: "text", text: "add the due date to each card" }], timestamp: Date.now() - 42_000 },
      { type: "tool_use", tool_name: "Edit", input: { file_path: "C:/repo/src/cards/due-date.ts", old_string: "a", new_string: "b" }, id: "live", timestamp: Date.now() - 40_000, parent_tool_use_id: null },
    ];
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess], get_active_sessions: [sess],
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await openChat(page, sess.session_id);
    await page.locator("#session-pane .session-composer").first().waitFor();
    await page.waitForTimeout(500);
    await page.locator("#session-pane .cs-ib").hover();
    await page.waitForTimeout(600);
    await page.addStyleTag({ content: NO_BANNER });
    // The tip and the icon it hangs over, in a 16:10 window at the bottom left.
    await page.screenshot({ path: path.join(IMG, "0.2.172", "status-tip.png"), clip: { x: 0, y: 700 - 350, width: 560, height: 350 } });
  });

  test("0.2.172 the app's own dropdown", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { theme: "void" }, save_settings: null } });
    await page.locator(".view-settings-chat-defaults").waitFor();
    const trigger = page.locator(".view-settings-chat-defaults .ccs-trigger").first();
    await trigger.waitFor();
    await trigger.click();
    const pop = page.locator(".ccs-pop:not(.is-leaving)").first();
    await pop.waitFor();
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: NO_BANNER });
    const rowBox = (await trigger.locator("xpath=ancestor::*[contains(@class,'kit-row')][1]").boundingBox())!;
    await shootUnion(page, [rowBox, (await pop.boundingBox())!], "0.2.172", "dropdown", 24);
  });

  // ---- 0.2.174 ---------------------------------------------------------------------------------
  const V174 = "0.2.174";

  test("0.2.174 the Plan card is one list and a sub opens under its line", async ({ page }) => {
    const CWD = "C:/Projects/cv-site";
    const MIN = 60_000;
    const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
    type Over = Parameters<typeof sessionInstance>[0];
    const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, project_id: "p-cv", ...over });
    const sub = (id: string, name: string, pid: number, over: Over = {}) => chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, started_at: ago(12 * MIN), ...over });
    const steps = [
      { text: "Read the order form brief", status: "done" }, { text: "Draw the totals row", status: "done" },
      { text: "Wire the phone layout", status: "active" }, { text: "Check the empty cart", status: "pending" },
      { text: "Write the tests", status: "pending" },
    ];
    const rows = [
      chat("main", "CV redesign", 101),
      sub("sub-run", "sc-56701 order form on a phone", 102, { busy: true, progress: { plan: steps as never, state_since: ago(2 * MIN) } }),
      sub("sub-run2", "sc-56704 seasonal menu page", 105, { busy: true, started_at: ago(8 * MIN), progress: { plan: null, state_since: ago(MIN) } }),
      sub("sub-queue", "sc-56702 photo gallery", 103, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "seasonal menu page" } as never }),
      sub("sub-done", "sc-56703 preview refresh", 104, { subchat_finished: true, awaiting: "done", started_at: ago(50 * MIN), progress: { plan: null, state_since: ago(30 * MIN) } }),
    ];
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard", openSubAs: "line",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"],
        get_project_icon: null, get_project_tech: null,
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        load_dashboard_digest: { events: [] },
        list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
        list_done_history: { subs: [], total: 0 }, list_previews: [],
        get_sub_brief: { brief: { task: "Make the order form work on a phone", goal: "Orders arrive", done_when: "Totals match", kind: "build" } },
        freeze_session: null,
      },
    });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash-plan");
    await plan.locator(".pf-list").waitFor();
    await page.waitForTimeout(600);
    await plan.locator('.pf-feat[data-feat$="ticket:sc-56701"] > .pf-row').click();
    await expect(plan.locator(".pf-card.is-open")).toHaveCount(1);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(900);
    await page.addStyleTag({ content: NO_BANNER });
    // The card's top 500 px (the lists, the open box and the next lines) in a 16:10 window; its foot is empty.
    const pb = (await plan.boundingBox())!;
    await shootUnion(page, [{ x: pb.x, y: pb.y, width: pb.width, height: 500 }], V174, "plan-one-list", 20);
  });

  test("0.2.174 an open draft after an edit has the Send menu", async ({ page }) => {
    const sess = sessionInstance();
    const version = (n: number, body: string, author: "ai" | "user", note: string) => ({ n, body, author, note, created_at: "" });
    const draft = {
      id: "d1", topic: "Fix shipped", brief: "", receipts: [], state: "needs-you", origin_session_id: sess.session_id, origin_label: "",
      created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
      variants: [{
        recipient: "Lenar Rakhmatulin", handle_n: 1, current: 1, person: null, platform: "Shortcut", sent: false,
        target: { service: "shortcut", key: "sc-1234", id: "1234" }, person_name: "Lenar Rakhmatulin",
        versions: [version(1, "Fixed in **v0.2.150**, out Thursday the 14th.\n\nThe hover card now waits for the board to confirm the card id, so it stops flickering. Moving this to Ready for QA.", "ai", "First wording")],
      }],
    };
    const tool = "mcp__cc_conductor__write_draft";
    const history = [
      { type: "user_message", content: [{ type: "text", text: "comment on sc-1234 for lenar saying it's fixed" }], timestamp: 0 },
      { type: "tool_use", tool_name: tool, input: { action: "add", topic: "Fix shipped", recipient: "Lenar Rakhmatulin", body: "Fixed" }, id: "w1", timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: "w1", output: { type: "text", text: JSON.stringify({ ok: true, draft }) }, is_error: false, timestamp: 0 },
    ];
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess], get_active_sessions: [sess],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        ask_list_threads: [], list_previews: [], list_message_drafts: { drafts: [draft] },
        set_draft_body: null, set_draft_version: null, set_draft_state: null,
      },
    });
    await installFeedMarks(page);
    // A small store that answers an edit the way the daemon does (a new version of the wording, then the draft read back).
    await page.evaluate((initial) => {
      const w = window as unknown as {
        __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
        __ccListeners: Map<string, Set<(e: { payload: unknown }) => void>>;
      };
      type V = { n: number; body: string; author: string; note: string; created_at: string };
      const store = structuredClone(initial) as { variants: Array<{ current: number; versions: V[] }> };
      const orig = w.__TAURI__.core.invoke;
      w.__TAURI__.core.invoke = (cmd, args) => {
        const v = store.variants[0]!;
        if (cmd === "list_message_drafts") return Promise.resolve({ drafts: [structuredClone(store)] });
        if (cmd === "set_draft_body") {
          const n = Math.max(...v.versions.map((x) => x.n)) + 1;
          v.versions.push({ n, body: String((args as { body?: string }).body ?? ""), author: "user", note: "", created_at: "" });
          v.current = n;
          w.__ccListeners.get("message-drafts-changed")?.forEach((cb) => cb({ payload: {} }));
          return Promise.resolve({ ok: true, draft: structuredClone(store) });
        }
        return orig(cmd, args);
      };
    }, draft);
    await openChat(page, sess.session_id);
    const feed = page.locator("#session-pane .cdash-left .cdash-feed");
    const card = feed.locator(".fd-row[data-kind='draft']");
    await card.waitFor();
    await card.locator(".fd-dr-text").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect(card.locator("[data-dr-sendmenu]")).toBeVisible({ timeout: 5000 });
    await card.locator("[data-dr-sendmenu]").click();
    await expect(card.locator(".fd-dr-sendlist .fd-dr-vrow")).toHaveText(["Send now", "Send after Claude checks"]);
    await page.waitForTimeout(700);
    // The swipe tray sits behind the card and only shows through a drag.
    await page.addStyleTag({ content: ".fd-tray { display: none !important; }" });
    await alone(page, ["#session-pane .cdash-left .cdash-feed"]);
    await shoot(page, feed, V174, "send-after-check", 16);
  });

  test("0.2.174 the preview menu has a File group", async ({ page }) => {
    const snap = { id: "snap-1", slug: "handover-report", title: "Handover report", source: "chat", session_id: "sess-1", version: 3, created_at: new Date().toISOString() };
    await page.setViewportSize({ width: 1100, height: 700 });
    await mountView(page, {
      invoke: {
        list_previews: [snap],
        get_preview: { ...snap, html: "<main style='padding:28px;font-family:system-ui;background:#15151e;color:#e0e0e0'><h1>Handover report</h1><p>Three things changed this week.</p><ul><li>Orders arrive on a phone</li><li>Totals match</li><li>The empty cart is handled</li></ul></main>" },
        render_preview_doc: "data:text/html,<body style='margin:0;background:%2315151e;color:%23e0e0e0;font-family:system-ui'><main style='padding:28px'><h1>Handover report</h1><p>Three things changed this week.</p><ul><li>Orders arrive on a phone</li><li>Totals match</li><li>The empty cart is handled</li></ul></main></body>",
        write_preview_file: "C:\\tmp\\claude-conductor-preview\\handover-report-v3.html",
        open_external: null,
      },
    });
    await mountSessionsLayout(page);
    await page.evaluate(() => (window as unknown as { __preview: { open(id: string): void } }).__preview.open("snap-1"));
    // mountSessionsLayout pins its view above the body-level menu, which the real app never does.
    await page.evaluate(() => { document.querySelector<HTMLElement>(".view-sessions")!.style.zIndex = "1"; });
    await dark(page);
    await page.addStyleTag({ content: NO_BANNER });
    const panel = page.locator('.sp-panel[data-active="preview"]');
    await panel.waitFor();
    await page.waitForTimeout(800);
    await panel.locator('.pv-head [data-act="more"]').click();
    await expect(page.locator(".smore-item[data-file]")).toHaveCount(4);
    await page.waitForTimeout(300);
    const menu = page.locator(".smore-item[data-file]").first().locator("xpath=ancestor::*[contains(@class,'menu')][1]");
    const mb = (await menu.boundingBox())!;
    const pb = (await panel.boundingBox())!;
    await shootUnion(page, [{ x: pb.x, y: pb.y, width: pb.width, height: Math.min(pb.height, mb.y + mb.height - pb.y) }, mb], V174, "preview-file-menu", 20);
  });

  test("0.2.174 a question card in a narrow window ends at the rail with Send whole", async ({ page }) => {
    const sess = sessionInstance();
    const questions = [{
      question: "The order form now fits a phone and the totals row stays in view.\n\n**Not tested:** a real phone.\n\nDoes this look right, or should something change?",
      header: "Look",
      domain: "ux",
      options: [
        { label: "Good", description: "Keep it as is." },
        { label: "Change something", description: "Tell me what to tune." },
      ],
    }];
    // Mounted wide, then narrowed: the desktop rail is built once at mount, so a window dragged narrow keeps it.
    await page.setViewportSize({ width: 1100, height: 760 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [sess], get_active_sessions: [sess],
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      },
    });
    await openChat(page, sess.session_id);
    await page.locator("#session-pane .session-composer").waitFor();
    await page.waitForTimeout(600);
    await page.evaluate(async (q) => {
      const qm = await import("/views/sessions/permission-modal/index.ts");
      qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: q as never });
    }, questions);
    await page.locator(".prompt-card").waitFor();
    // 780 by 488 is the cards' 16:10, so the whole narrow window is the picture.
    await page.setViewportSize({ width: 780, height: 488 });
    await page.waitForTimeout(900);
    // Only the question page and the rail: the chat's floating head would sit on top of the card's title.
    await alone(page, [".prompt-card", ".sp-strip"]);
    await expect(page.locator(".sp-strip")).toBeVisible();
    await expect(page.locator(".prompt-card__answer-bar .prompt-answer-send")).toBeVisible();
    await page.screenshot({ path: path.join(IMG, V174, "narrow-question.png") });
  });

  // ---- 0.2.175 ---------------------------------------------------------------------------------
  const V175 = "0.2.175";

  test("0.2.175 a closed draft card has no Copy", async ({ page }) => {
    const sess = sessionInstance();
    const draft = {
      id: "d1", topic: "Fix shipped", brief: "", receipts: [], state: "needs-you", origin_session_id: sess.session_id, origin_label: "",
      created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
      variants: [{
        recipient: "Lenar Rakhmatulin", handle_n: 1, current: 1, person: null, platform: "Shortcut", sent: false,
        target: { service: "shortcut", key: "sc-1234", id: "1234" }, person_name: "Lenar Rakhmatulin",
        versions: [{ n: 1, body: "Fixed in **v0.2.150**, out Thursday the 14th.\n\nThe hover card now waits for the board to confirm the card id, so it stops flickering. Moving this to Ready for QA.", author: "ai", note: "First wording", created_at: "" }],
      }],
    };
    const tool = "mcp__cc_conductor__write_draft";
    const history = [
      { type: "user_message", content: [{ type: "text", text: "comment on sc-1234 for lenar saying it's fixed" }], timestamp: 0 },
      { type: "tool_use", tool_name: tool, input: { action: "add", topic: "Fix shipped", recipient: "Lenar Rakhmatulin", body: "Fixed" }, id: "w1", timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: "w1", output: { type: "text", text: JSON.stringify({ ok: true, draft }) }, is_error: false, timestamp: 0 },
    ];
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess], get_active_sessions: [sess],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        ask_list_threads: [], list_previews: [], list_message_drafts: { drafts: [draft] },
      },
    });
    await installFeedMarks(page);
    await openChat(page, sess.session_id);
    const feed = page.locator("#session-pane .cdash-left .cdash-feed");
    const card = feed.locator(".fd-row[data-kind='draft']");
    await card.waitFor();
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: ".fd-tray { display: none !important; }" });
    await alone(page, ["#session-pane .cdash-left .cdash-feed"]);
    await shoot(page, feed, V175, "draft-closed", 16);
  });

  // ---- 0.2.176 ---------------------------------------------------------------------------------
  const V176 = "0.2.176";

  test("0.2.176 a Google account in Settings, Accounts", async ({ page }) => {
    const sub = {
      id: "acct-sub", label: "Personal", colour: "#8b5cf6", icon: "user", config_dir: "", chrome_profile_dir: "",
      email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
      fleet_eligible: false, kind: "subscription",
    };
    const google = {
      id: "acct-google", label: "Google", colour: "#4285f4", icon: "user", config_dir: "", chrome_profile_dir: "",
      email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
      harness: {
        provider: "google",
        models: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-helium", "gemini-4-hydrogen"].map((id) => ({ id, label: id, efforts: ["low", "medium", "high", "xhigh"] })),
        default_model: "gemini-4-neon",
      },
    };
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "settings-accounts",
      invoke: {
        list_accounts: [sub, google],
        get_settings: { theme: "void", default_account_id: "acct-sub" },
        get_auth_state_map: {}, get_terminal_identity: null, list_api_keys: [], get_api_credit_status: {},
        list_provider_usage: {}, get_usage_map: {}, list_auto_accept: [], list_subchats_on: [],
        get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
        harness_agy_installed: true,
      },
    });
    const section = page.locator('.acc-row[data-id="acct-google"]');
    await section.waitFor();
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await shoot(page, section, V176, "google-account", 40);
  });

  test("0.2.176 a Feed draft and its note are one card with Draft and Note tabs", async ({ page }) => {
    const sess = sessionInstance();
    const draft = {
      id: "t1", topic: "Reply to Tena", brief: "", receipts: [], state: "needs-you", origin_session_id: sess.session_id, origin_label: "",
      created_at: "", updated_at: "2026-12-18T09:00:00Z", seen_by_origin: true, turn: 4,
      variants: [{
        recipient: "Tena Golem", handle_n: 1, current: 1, person: null, platform: "Slack", sent: false, target: null, person_name: "Tena Golem",
        versions: [{ n: 1, body: "Hi Tena, thanks for the nudge. The Revenue and Funnel design is in review and I will post the link in the thread today.", author: "ai", note: "First wording", created_at: "" }],
      }],
    };
    const text = "Draft for Tena is ready: it answers her question about the Revenue and Funnel design nudge.";
    const history = [
      { type: "user_message", content: [{ type: "text", text: "answer tena about the nudge" }], timestamp: 0 },
      { type: "tool_use", tool_name: "mcp__cc_conductor__send_message", input: { kind: "answer", verdict: "Draft ready", text }, id: "s1", timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: "s1", output: { type: "text", text: JSON.stringify({ ok: true, message: 1, turn: 4 }) }, is_error: false, timestamp: 0 },
      { type: "tool_use", tool_name: "mcp__cc_conductor__write_draft", input: { action: "add", topic: "Reply to Tena", recipient: "Tena Golem", body: "Hi Tena" }, id: "w1", timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: "w1", output: { type: "text", text: JSON.stringify({ ok: true, draft }) }, is_error: false, timestamp: 0 },
      { type: "tool_use", tool_name: "mcp__cc_conductor__report_turn_status", input: { status: "done" }, id: "st1", timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: "st1", output: { type: "text", text: JSON.stringify({ ok: true }) }, is_error: false, timestamp: 0 },
    ];
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [sess], get_active_sessions: [sess],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        ask_list_threads: [], list_previews: [], list_message_drafts: { drafts: [draft] },
      },
    });
    await installFeedMarks(page);
    await openChat(page, sess.session_id);
    const feed = page.locator("#session-pane .cdash-left .cdash-feed");
    const card = feed.locator(".fd-row[data-kind='draft']");
    await card.waitFor();
    await card.locator(".fd-dr-text").first().click();
    await expect(card.locator(".fd-ctabs .fd-tab")).toHaveText(["Draft", "Note"]);
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: ".fd-tray { display: none !important; }" });
    await alone(page, ["#session-pane .cdash-left .cdash-feed"]);
    await shoot(page, feed, V176, "draft-note-tabs", 16);
  });
});
// Checked after the visible app name became Sir: nothing here asserts the old name.

// Reviewed 2026-12-11: the Drafts panel gained rodge pointer rows; this spec's contract is unaffected (run green).

// Reviewed 2026-12-11 (a 0.2.171 What's new item for the phone's removed message strip): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.

// Re-run green 2026-12-15 after the project rail's account, tracker, browser and payment group selects became cc-select; contract unchanged.
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// 0.2.177 entry added to src/changelog/entries.ts: contract unchanged (reviewed).
// 0.2.178 entry added to src/changelog/entries.ts: contract unchanged (reviewed).
// 0.2.179 entry added to src/changelog/entries.ts: contract unchanged (reviewed).

const V180 = "0.2.180";

test("0.2.180 the mode popup shows what Sleep will pause and what keeps going", async ({ page }) => {
  const chat = (id: string, name: string, state = "idle") => ({ id, name, state });
  const SLEEP = {
    mode: "sleep",
    headline: "Chats will pause when they ask",
    pause: [
      { project_id: "p-sir", name: "Sir", chats: [chat("a", "Fix the login", "running"), chat("b", "Mode popup", "idle"), chat("c", "Release gate", "waiting")], note: "" },
      { project_id: "p-zng", name: "Zng app", chats: [chat("d", "Billing", "idle"), chat("e", "Chat", "waiting")], note: "" },
    ],
    keeps: [{ project_id: "p-biller", name: "Biller", chats: [chat("g", "Invoices", "running")], note: "own final stamps only" }],
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: { get_mode: { mode: null, flags: [] }, set_mode: { mode: "sleep", flags: [] } } });
  await page.evaluate((sleep) => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
    const orig = core.invoke;
    core.invoke = (cmd, args) => (cmd === "mode_preview" ? Promise.resolve(sleep) : orig(cmd, args));
  }, SLEEP);
  await runPaletteCommand(page, "Mode");
  await page.locator(".mode-popup").waitFor();
  await page.locator('.mode-card[data-mode="sleep"]').click();
  await page.locator(".mode-details-toggle").click();
  await page.waitForTimeout(400);
  await shoot(page, page.locator(".mode-popup"), V180, "mode-popup", 24);
});

test("0.2.180 Spoken asks lists dozens of voices with a sample to hear", async ({ page }) => {
  const NAMES = ["Alba", "Bill Boerst", "George", "Peter Yearsley", "Marius", "Anna", "Charles", "Eve"];
  const voices = NAMES.map((name, i) => ({
    id: `pocket:v${i}`, name, engine: "pocket", gender: i % 4 === 3 ? "female" : "male", accent: null,
    sound: i % 2 ? "A low voice." : "A mid-range voice.", pros: ["Runs on this PC"], cons: ["About 3 s to render a line"],
    licence: "CC0-1.0", licence_url: "https://creativecommons.org/", credit: "", clip: `clips/v${i}.mp3`, bytes: 24000, seconds: 3,
  }));
  await page.route("https://sirbepy.dev/sir-voices/voices.json*", (route) => route.fulfill({ json: { version: 1, voices }, headers: { "access-control-allow-origin": "*" } }));
  const engines = [
    { engine: "pocket", ready: true, command: "", size: "a few hundred MB" },
    { engine: "kokoro", ready: false, command: "setup", size: "about 120 MB" },
    { engine: "piper", ready: true, command: "", size: "nothing to download" },
  ];
  await page.setViewportSize({ width: 900, height: 700 });
  await mountView(page, {
    view: "settings-speech",
    invoke: {
      get_settings: { theme: "void", poll_interval_secs: 900, speech: { voice: "pocket:v1" } }, save_settings: null,
      speech_voices: { engines, marks: [], sidecar_found: true },
      speech_status: { quiet_until_ms: null, speaking: false }, speech_preview: null, speech_stop: { quiet_until_ms: null, speaking: false },
    },
  });
  await page.locator(".sp-voice").first().waitFor();
  await page.waitForTimeout(400);
  await shoot(page, page.locator(".view-settings-speech"), V180, "spoken-asks-voices", 12);
});
// 0.2.180 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed).

const V181 = "0.2.181";

test("0.2.181 a missed question a few days old has a Dismiss on its line", async ({ page }) => {
  const session = sessionInstance();
  const ask = "mcp__cc_conductor__ask_user_question";
  const at = Date.now() - 3 * 86_400_000;
  const events = [
    { type: "user_message", content: [{ type: "text", text: "run the todos" }], timestamp: at - 60_000 },
    { type: "tool_use", tool_name: ask, id: "toolu_old", timestamp: at, parent_tool_use_id: null,
      input: { questions: [{ question: "**10 todos cannot run without you: pc-1065 flutter e2e login** pick one", options: [{ label: "Yes" }, { label: "No" }] }] } },
    { type: "tool_result", tool_use_id: "toolu_old", output: { type: "text", text: '{"acknowledged":true,"note":"The card is shown."}' }, is_error: false, timestamp: at },
  ];
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions", chatView: "dashboard",
    invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [session], get_active_sessions: [session], list_pending_prompts: [], get_skipped_question_marks: [], get_session_drafts: {}, respond_question: false, load_history_page: { events, oldest_seq: 0, newest_seq: 3, has_more: false } },
  });
  await openChat(page, session.session_id);
  await page.locator("#session-pane .cdash").waitFor();
  const row = page.locator("#session-pane .cdash-plan .pq-host .pf-row");
  await row.hover();
  await row.locator(".pq-x").waitFor();
  await page.waitForTimeout(300);
  await shoot(page, page.locator("#session-pane .cdash-plan"), V181, "missed-question-dismiss", 20);
});
// 0.2.181 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed).
// Reviewed for the project settings Worktrees group (R4): this spec's contract is unaffected.

const V182 = "0.2.182";

test("0.2.182 the Every job strip sets one model and effort on all 11 jobs of a group", async ({ page }) => {
  const sub = { ...acc("acct-sub", "Claude personal", "#d97757", "sparkle", "subscription"), org_uuid: "org-1" };
  await page.setViewportSize({ width: 1100, height: 900 });
  await mountView(page, {
    view: "settings-models",
    invoke: {
      list_accounts: [sub],
      list_projects: [{ id: "p1", path: "C:/a", name: "sir", payment_group: "personal" }],
      get_settings: { theme: "void", routing: { groups: { personal: {}, client: {} } }, default_account_id: "acct-sub" },
      save_settings: null,
      get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
      get_auth_state_map: {}, get_terminal_identity: null, get_api_credit_status: {},
      get_provider_usage: { usage: {}, tokens: {} },
    },
  });
  await page.locator("#mp-bulk-personal").waitFor();
  await pickCc(page.locator("#mp-bulk-model-personal"), "opus");
  await pickCc(page.locator("#mp-bulk-effort-personal"), "high");
  await page.locator("#mp-bulk-personal").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  await shoot(page, page.locator("#mp-bulk-personal"), V182, "every-job-strip", 40);
});

test("0.2.182 a question card carries a command to copy and a play chip on an option", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { invoke: { list_slash_commands: [] } });
  await page.evaluate(async () => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      questions: [{
        question: "**Which pickup sound?**\n\nRun this first to hear them in the app, then pick one.",
        header: "Sound", domain: "ux", copy: "git -C C:/repo rebase --abort && git status",
        options: [
          { label: "Chime", description: "soft, two notes", badges: ["recommended"], sound: "C:/snd/chime.wav" },
          { label: "Blip", description: "short and dry", sound: "C:/snd/blip.wav" },
          { label: "Silent", description: "no sound at all" },
        ],
      }],
      submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip", onSubmit: () => {}, onCancel: () => {},
    });
  });
  const card = page.locator(".prompt-card");
  await card.waitFor();
  await page.waitForTimeout(500);
  await shoot(page, card, V182, "question-copy-sound", 24);
});

test("0.2.182 a Google chat in the sessions view", async ({ page }) => {
  const google = {
    id: "acct-google", label: "Google", colour: "#4285f4", icon: "user", config_dir: "", chrome_profile_dir: "",
    email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
    harness: { provider: "google", models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high"] }], default_model: "gemini-4-neon" },
  };
  const session = sessionInstance({ session_id: "g", name: "Write the migration", pid: 101, model: "gemini-4-neon", effort: "high", cwd: "C:/Projects/zng-app", project_id: "p1", account_id: "acct-google" });
  const hist = [
    userMsg("add a created_at column to orders and backfill it"),
    assistantMsg("Done. The migration adds created_at, fills old rows from the first payment and rolls back cleanly. The tests pass."),
  ];
  await page.setViewportSize({ width: 820, height: 512 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_accounts: [google],
      list_instances: [session], get_active_sessions: [session],
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: { events: hist, oldest_seq: 0, newest_seq: hist.length, has_more: false },
      context_status: null, list_slash_commands: [], list_auto_accept: [], list_subchats_on: [],
      get_settings: { theme: "void" },
    },
  });
  await openChat(page, session.session_id);
  await page.locator("#session-pane .session-composer").waitFor();
  await expect(page.getByText("backfill it")).toBeVisible();
  await expect(page.locator("#session-pane .sb-model-effort-btn .ph-google-logo")).toHaveCount(1);
  await page.waitForTimeout(800);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  await shoot(page, page.locator("#session-pane"), V182, "google-core-chat", 0);
});
// 0.2.182 entry added to src/changelog/entries.ts (three pictures): contract unchanged (reviewed).

const V183 = "0.2.183";
test("0.2.183 the brain digest switch in chat settings", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 2200 });
  await mountView(page, { view: "settings-brain", invoke: { get_settings: { theme: "void", brainEnabled: true, brainReview: true }, save_settings: null } });
  const row = page.locator(".kit-row", { has: page.locator("#chatDefaultsBrainDigest") });
  await expect(row).toBeVisible();
  await page.waitForTimeout(600);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  const rows = page.locator(".kit-row", { has: page.locator("#chatDefaultsBrainReview, #chatDefaultsBrainDigest") });
  const boxes = [];
  for (const el of await rows.all()) boxes.push((await el.boundingBox())!);
  await shootUnion(page, boxes, V183, "brain-digest", 40);
});
// 0.2.183 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed).

const V184 = "0.2.184";
test("0.2.184 Settings is a full-screen page with the flat accounts list", async ({ page }) => {
  const accounts = [
    { ...acc("acct-personal", "Personal", "#d97757", "sparkle", "subscription"), org_uuid: "org-1" },
    { ...acc("acct-work", "Work", "#4f8fea", "briefcase", "subscription"), org_uuid: "org-2" },
    { ...acc("acct-credit", "API credit", "#57b894", "flask", "api_credit"), org_uuid: "org-1" },
  ];
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, {
    view: "blank",
    invoke: {
      list_accounts: accounts,
      get_settings: { theme: "void", default_account_id: "acct-personal" },
      save_settings: null,
      get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
      get_auth_state_map: {}, get_terminal_identity: null, list_api_keys: [], get_api_credit_status: {},
      get_usage_map: { "acct-personal": usage("acct-personal", 34, 18), "acct-work": usage("acct-work", 8, 41) },
      get_provider_usage: { usage: {}, tokens: {} },
      get_app_version: "0.2.184", list_projects: [], list_installed_skills: [], get_settings_load_notice: null,
      list_machines: { self: { machine_id: "m0", label: "Desktop", os: "windows" }, peers: [] },
      list_remote_devices: [], remote_access_status: { enabled: false }, list_auto_accept: [],
    },
  });
  // The Chats window the way boot builds it: a chat underneath and the standalone rail.
  await page.evaluate(async () => {
    document.body.classList.add("chats-window-mode");
    const chat = document.createElement("main");
    chat.style.cssText = "position:fixed;inset:0 44px 0 0;background:#14141c";
    document.body.appendChild(chat);
    (await import("/shared/navigation.ts")).setActiveView("sessions");
    const rail = await import("/shared/app-rail.ts");
    rail.mountAppRail();
    rail.syncAppRail("sessions");
  });
  await page.locator('#app-rail [data-rail-go="settings"]').click();
  await page.locator('.settings-page .sp-ni[data-go="settings-accounts"]').click();
  await expect(page.locator(".settings-page #acc-list .acc-row")).toHaveCount(3);
  await page.waitForTimeout(800);
  // The section list scrolls its open row into view; the picture wants the search field on top.
  await page.locator(".settings-page .sp-nav").evaluate((nav) => {
    for (const el of [nav, ...nav.querySelectorAll<HTMLElement>("*")]) el.scrollTop = 0;
  });
  await page.mouse.move(1270, 790);
  await page.waitForTimeout(200);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  await page.screenshot({ path: path.join(IMG, V184, "settings-page.png"), clip: { x: 0, y: 0, width: 1280, height: 800 } });
});

test("0.2.184 Needs you shows quiet rows while it loads", async ({ page }) => {
  const main = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
  const at = Date.parse("2026-12-25T09:00:00Z");
  const history = [{ type: "user_message", content: [{ type: "text", text: "run the release gate" }], timestamp: at / 1000 }];
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions", chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE, list_instances: [main], get_active_sessions: [main], list_subchats_on: ["main"], list_subchat_cards: [],
      load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      load_dashboard_digest: { events: [], continues_from: null },
      answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
    },
  });
  await installFeedMarks(page);
  // What Joe cleared is slow to read, so the Feed is caught while it loads.
  await page.evaluate(() => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (cmd: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
    const orig = core.invoke;
    core.invoke = (cmd, a) => (cmd === "answers_state" ? new Promise(() => {}) : orig(cmd, a));
  });
  await openChat(page, "main");
  await expect(page.locator("#session-pane .cdash-feed .fd-skel .fd-skel-row").first()).toBeVisible();
  await page.waitForTimeout(600);
  // The chat list's column sits at the crop's left edge, so it is hidden to keep the picture on the Feed.
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; } #sessions-list { visibility: hidden !important; }" });
  await shoot(page, page.locator("#session-pane .cdash-feed"), V184, "needs-you-loading", 24);
});
// 0.2.184 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed).
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.

const V185 = "0.2.185";
test("0.2.185 Jarvis is home: Usage and Projects cards in its right column", async ({ page }) => {
  const now = Date.now();
  const inHours = (h: number): string => new Date(now + h * 3_600_000).toISOString();
  const snap = (five: number, seven: number, fiveIn: number, sevenIn: number) => ({
    captured_at: new Date(now).toISOString(),
    five_hour: { utilization: five, resets_at: inHours(fiveIn) },
    seven_day: { utilization: seven, resets_at: inHours(sevenIn) },
  });
  const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
  await openJarvis(page, "desktop", {
    inChats: true,
    invoke: {
      list_accounts: [
        { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" },
        { ...base, id: "acc-work", label: "work", colour: "#f59e0b", icon: "briefcase", kind: "subscription" },
      ],
      get_usage_map: { "acc-personal": snap(38, 15, 2.2, 114), "acc-work": snap(71, 48, 0.8, 64) },
      get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} },
      get_auth_state_map: {},
    },
  });
  const right = page.locator("#session-pane .cdash-right");
  await right.locator('[data-zone="usage"] .ug-acct').first().waitFor();
  await expect(right.locator(".jv-projects")).toBeVisible();
  await page.waitForTimeout(800);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  await shoot(page, right, V185, "jarvis-home", 16);
});
// 0.2.185 entry added to src/changelog/entries.ts: contract unchanged (reviewed).

const V186 = "0.2.186";
test("0.2.186 Projects card: right-click menu with the Open in flyout", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  const card = page.locator("#session-pane .jv-projects");
  await page.locator('#session-pane .jpc-row[aria-label^="conductor: "]').click({ button: "right" });
  const menu = page.locator(".jpc-menu:not(.jpc-flyout)");
  await menu.waitFor();
  await menu.getByText("Open in").hover();
  const flyout = page.locator(".jpc-flyout");
  await flyout.waitFor();
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  const boxes = [await card.boundingBox(), await menu.boundingBox(), await flyout.boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
  await shootUnion(page, boxes, V186, "projects-card-menu", 16);
});
test("0.2.186 Jarvis Feed holds every project's cards", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  const feed = page.locator('#session-pane [data-zone="feed"]');
  await feed.locator('[data-fd-item="ask:rg1/q2"]').waitFor();
  await page.waitForTimeout(600);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  // The first four cards, each led by its project's face: a taller crop would pull in the right column.
  const items = await feed.locator(".fd-item").all();
  const boxes = (await Promise.all(items.slice(0, 4).map((i) => i.boundingBox()))).filter((b): b is NonNullable<typeof b> => !!b);
  await shootUnion(page, boxes, V186, "jarvis-feed-projects", 14);
});
test("0.2.186 Permissions page can add an allow rule", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const global = "C:/Users/joe/.claude/settings.json";
  await mountView(page, {
    view: "settings-permissions",
    invoke: {
      get_settings: { theme: "void", poll_interval_secs: 900, projects: [{ id: "p1", path: "C:/code/zng-app", name: "zng-app" }, { id: "p2", path: "C:/code/sir", name: "sir" }] },
      cli_permissions_get: {
        global: { path: global, rules: ["Workflow", "Bash(git status*)"] },
        projects: { "C:/code/zng-app": { path: "C:/code/zng-app/.claude/settings.local.json", rules: ["Edit(C:/code/zng-app/**)"] }, "C:/code/sir": { path: "C:/code/sir/.claude/settings.local.json", rules: [] } },
      },
    },
  });
  const section = page.locator("#perm-allow");
  await section.locator(".perm-allow__rule").first().waitFor();
  await section.locator(".perm-add__rule").fill("mcp__cc_conductor__spawn_chat");
  await page.waitForTimeout(1500);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  const boxes = [await section.locator(".perm-add").boundingBox(), await section.locator(".perm-allow__block").first().boundingBox(), await section.locator(".perm-allow__block").nth(1).boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
  await shootUnion(page, boxes, V186, "allow-rules", 20);
});
test("0.2.186 A project's new-chat box goes to Jarvis", async ({ page }) => {
  const CWD = "C:/Projects/alpha";
  const jarvis = sessionInstance({ session_id: "jarvis-1", name: "Jarvis", pid: 101, cwd: "C:/Users/joe/jarvis", jarvis: true, busy: false, awaiting: "done" });
  const rows = [jarvis];
  await page.setViewportSize({ width: 900, height: 420 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: rows, get_active_sessions: rows, list_subchats_on: ["jarvis-1"],
      list_projects: [{ id: "p-alpha", path: CWD, name: "alpha", default_model: null, default_effort: null, main_chat_id: null }],
      dashboard_list_targets: [{
        target: { kind: "group", id: "g-alpha", name: "alpha", repos: [{ cwd: CWD, name: "alpha", project_id: null }] },
        last_active_ms: 0, live_count: 0, question_count: 0, working_count: 0,
      }],
      start_session: "real-new", send_message: null, set_auto_accept: null,
      set_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" }, clear_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" },
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      context_status: null, list_slash_commands: [], list_auto_accept: [],
    },
  });
  await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
  await page.evaluate(() => {
    (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
      .__launchDraftForTest({ path: "C:/Projects/alpha", name: "alpha" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: true });
  });
  await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
  const route = page.locator("#session-pane .draft-main-route");
  await expect(route).toContainText("Goes to Jarvis, for alpha");
  await page.locator("#session-pane .session-composer .composer-textarea").fill("Add a dark mode toggle to the settings page");
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  const boxes = [await route.boundingBox(), await page.locator("#session-pane .session-composer").boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
  await shootUnion(page, boxes, V186, "new-chat-to-jarvis", 24);
});
// 0.2.186 entry added to src/changelog/entries.ts: contract unchanged (reviewed).

const V187 = "0.2.187";
test("0.2.187 A project's own page, with + New main chat", async ({ page }) => {
  // A past release's picture: a plain run would rewrite the shipped PNG, so it runs only when asked for, like the 0.2.190+ blocks.
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");
  const CWD = "C:/Projects/claude_usage_in_taskbar";
  const rows = [
    sessionInstance({ session_id: "s-w", pid: 201, name: "Loop todos: cycle 3", cwd: CWD, busy: true, awaiting: "working" }),
    sessionInstance({ session_id: "s-q", pid: 202, name: "Projects dashboard brainstorm", cwd: CWD, awaiting: "question" }),
  ];
  await page.setViewportSize({ width: 1032, height: 560 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows,
      dashboard_list_targets: [], dashboard_snapshot: conductorSnapshot(), dashboard_history: conductorHistory(),
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await chatsLoaded(page);
  await openChat(page, "s-q");
  await page.keyboard.press("Control+Shift+D");
  const root = page.locator(".pd-root.is-page");
  await root.waitFor();
  const chips = page.locator(".pd-qa-host.is-page");
  await expect(chips.locator(".pd-chip").nth(1)).toHaveText("+ New main chat");
  await page.waitForTimeout(900);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  const boxes = [await root.locator(".pd-head").boundingBox(), await chips.boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
  await shootUnion(page, boxes, V187, "project-page", 16);
});
test("0.2.187 Jarvis's subs sit under the project they run in", async ({ page }) => {
  const JV = "C:/Users/joe/AppData/Roaming/sir/jarvis-home";
  const CC = "C:/Projects/claude_conductor";
  const proj = (id: string, name: string, p: string) => ({ id, name, path: p, avatar: null, created_at: "", last_active_at: null, main_chat_id: id === "p-jv" ? "jarvis" : null });
  const sub = (id: string, name: string, cwd: string, project_id: string, over: Record<string, unknown> = {}) =>
    sessionInstance({ session_id: id, name, cwd, project_id, busy: false, awaiting: null, subchat_of: "jarvis", ...over } as never);
  const rows = [
    sessionInstance({ session_id: "jarvis", name: "Jarvis", cwd: JV, project_id: "p-jv", jarvis: true, busy: true } as never),
    sub("cc1", "Sidebar grouping fix", `${CC}/.claude/worktrees/sub-1/tree`, "p-cc", { busy: true }),
    sub("cc2", "Project dashboard fix", `${CC}/.claude/worktrees/sub-2/tree`, "p-cc", { awaiting: "question" }),
  ];
  await openJarvis(page, "desktop", {
    facts: false,
    invoke: {
      list_instances: rows, get_active_sessions: rows, list_subchats_on: ["jarvis"], attention_queue: { items: [] },
      list_projects: [proj("p-jv", "jarvis-home", JV), proj("p-cc", "claude_conductor", CC)],
      list_repo_groups: [],
    },
  });
  const pane = page.locator("#session-pane");
  const cc = pane.locator('.jpc-row[aria-label^="claude_conductor: "]');
  await cc.click();
  const pop = page.locator(".jpc-pop-plan");
  await expect(pop).toContainText("Sidebar grouping fix");
  await page.waitForTimeout(700);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  const boxes = [await cc.boundingBox(), await pop.boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
  await shootUnion(page, boxes, V187, "subs-under-project", 40);
});
test("0.2.187 A question card names the asking chat's project", async ({ page }) => {
  const rows = [
    sessionInstance({ session_id: "main", name: "CV redesign", pid: 101, cwd: "C:/Projects/cv_site", project_id: "p-cv" }),
    sessionInstance({ session_id: "sub-a", name: "Review session code", pid: 102, subchat_of: "main", cwd: "C:/Projects/cv_site", project_id: "p-cv", busy: true }),
  ];
  await page.setViewportSize({ width: 1000, height: 720 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows, list_subchats_on: ["main"], get_project_icon: null,
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      respond_question: false, send_message: null, confirm_question_rendered: null, list_auto_accept: [], set_auto_accept: null,
    },
  });
  await chatsLoaded(page);
  await openChat(page, "main");
  await page.locator("#session-pane .session-composer").waitFor();
  await fireEvent(page, "question-requested", [{
    id: "prompt-q", session_id: "sub-a", display_session_id: "main", seq: 1, sub_name: "Review session code",
    title: "Which layout for the page?",
    questions: [{ question: "Two columns or one?", header: "Layout", options: [{ label: "Two columns", description: "Wide, with a side list" }, { label: "One column", description: "Simple and narrow" }] }],
  }]);
  const card = page.locator(".prompt-card");
  await card.waitFor();
  await page.waitForTimeout(900);
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  await shoot(page, card, V187, "question-card-head", 20);
});
test.describe("0.2.187 phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  test("0.2.187 The phone's chat menu holds Settings", async ({ page }) => {
    const rows = [sessionInstance({ session_id: "a", name: "Fix the footer", pid: 101, model: "claude-opus-5-5", cwd: "C:/Projects/conductor", project_id: "p-cc", account_id: "acc-1" })];
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: rows, get_active_sessions: rows, get_project_icon: null, get_project_tech: null,
        list_accounts: [{ id: "acc-1", label: "personal", icon: "user", colour: "#8b5cf6", kind: "subscription" }],
        get_git_info: { branch: "master", repo: "conductor", ahead: 3, behind: 0, sha: "abc1234", insertions: null, deletions: null },
        context_status: { pct_used: 34, occupancy: 68000, window: 200000, window_known: true },
      },
    });
    await chatsLoaded(page);
    await openChat(page, "a");
    await page.locator("#session-pane .session-composer textarea").waitFor();
    await page.locator("#viewMoreBtn").tap();
    await page.locator('.msheet[data-state="open"]').waitFor();
    await expect.poll(() => page.locator(".msheet").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--msheet-at"))).toBe("1");
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.screenshot({ path: path.join(IMG, V187, "phone-menu-settings.png") });
  });
});
// 0.2.187 entry added to src/changelog/entries.ts: contract unchanged (reviewed).

// 0.2.188: capture-only, gated like the first block (these write PNGs into src/changelog/img/0.2.188/).
const V188 = "0.2.188";
const hideBanner = (page: Page) => page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
test.describe("0.2.188 @changelog-assets", () => {
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");

  test("0.2.188 The Projects card's All projects button", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, icons: true });
    const card = page.locator("#session-pane .jv-projects");
    const all = card.getByRole("button", { name: /all projects/i }).first();
    await all.hover();
    await page.waitForTimeout(500);
    await hideBanner(page);
    await shoot(page, card, V188, "projects-card-all-projects", 24);
  });

  test("0.2.188 A project's page is Jarvis scoped to the project", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, icons: true });
    await page.evaluate(async () => { await (await import("/views/sessions/project-page.ts")).openProjectPage("C:/Projects/conductor", "p-cc"); });
    await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
    await page.locator('#session-pane [data-zone="feed"] [data-fd-item="ask:cc3/q1"]').waitFor();
    await page.setViewportSize({ width: 1120, height: 700 });
    await page.waitForTimeout(900);
    await hideBanner(page);
    const parts = ["#session-pane .cds-name", '#session-pane [data-zone="feed"]', '#session-pane [data-zone="plan"]', "#session-pane .session-composer"];
    const boxes = (await Promise.all(parts.map((p) => page.locator(p).first().boundingBox()))).filter((b): b is NonNullable<typeof b> => !!b);
    await shootUnion(page, boxes, V188, "project-page-dashboard", 12);
  });

  test("0.2.188 The Jarvis chat draws no bar under its message box", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true });
    const composer = page.locator("#session-pane .session-composer").first();
    await composer.waitFor();
    await expect(page.locator("#session-pane .statusbar, #session-pane .session-statusbar")).toHaveCount(0);
    await page.setViewportSize({ width: 1000, height: 625 });
    await page.waitForTimeout(700);
    await hideBanner(page);
    await page.screenshot({ path: path.join(IMG, V188, "jarvis-box-no-bar.png"), clip: { x: 0, y: 0, width: 1000, height: 625 } });
  });

  test("0.2.188 A project's draft on Jarvis's Feed opens and copies there", async ({ page }) => {
    const draft = {
      id: "q3", topic: "Reply to Airion", brief: "", receipts: [], state: "needs-you", origin_session_id: "cc", origin_label: "",
      created_at: "", updated_at: "2026-12-29T09:00:00Z", seen_by_origin: true, turn: 4,
      variants: [{
        recipient: "Airion", handle_n: 1, current: 1, person: null, platform: "Slack", sent: false, target: null, person_name: "Airion",
        versions: [{ n: 1, body: "Hi Airion, the release is out. The project pages and the Feed changes are in, and I will post the notes in the thread today.", author: "ai", note: "First wording", created_at: "" }],
      }],
    };
    await openJarvis(page, "desktop", { inChats: true, invoke: { list_message_drafts: { drafts: [draft] }, ask_list_threads: [], list_previews: [] } });
    const item = page.locator('#session-pane [data-zone="feed"] [data-fd-item="draft:q3"]');
    await item.waitFor();
    await item.locator(".fd-dr-text").first().click().catch(() => {});
    await page.waitForTimeout(800);
    await hideBanner(page);
    await shoot(page, item, V188, "feed-draft-in-place", 40);
  });

  test("0.2.188 A project's new-chat box has no Plain chat switch", async ({ page }) => {
    const CWD = "C:/Projects/alpha";
    const jarvis = sessionInstance({ session_id: "jarvis-1", name: "Jarvis", pid: 101, cwd: "C:/Users/joe/jarvis", jarvis: true, busy: false, awaiting: "done" });
    const rows = [jarvis];
    await page.setViewportSize({ width: 900, height: 562 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: rows, get_active_sessions: rows, list_subchats_on: ["jarvis-1"],
        list_projects: [{ id: "p-alpha", path: CWD, name: "alpha", default_model: null, default_effort: null, main_chat_id: null }],
        dashboard_list_targets: [{
          target: { kind: "group", id: "g-alpha", name: "alpha", repos: [{ cwd: CWD, name: "alpha", project_id: null }] },
          last_active_ms: 0, live_count: 0, question_count: 0, working_count: 0,
        }],
        start_session: "real-new", send_message: null, set_auto_accept: null,
        set_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" }, clear_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        context_status: null, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
    await page.evaluate(() => {
      (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
        .__launchDraftForTest({ path: "C:/Projects/alpha", name: "alpha" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: true });
    });
    await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
    const route = page.locator("#session-pane .draft-main-route");
    await expect(route).toContainText("Goes to Jarvis, for alpha");
    await expect(route.locator(".dmr-switch-label")).toBeHidden();
    await page.locator("#session-pane .session-composer .composer-textarea").fill("Add a dark mode toggle to the settings page");
    await page.waitForTimeout(500);
    await hideBanner(page);
    const boxes = [await route.boundingBox(), await page.locator("#session-pane .session-composer").boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
    await shootUnion(page, boxes, V188, "new-chat-no-plain-switch", 24);
  });

  test("0.2.188 A finished project's message offers next steps as replies", async ({ page }) => {
    const sess = sessionInstance({ session_id: "cc-main", name: "Conductor", pid: 101, cwd: "C:/Projects/conductor", project_id: "p-cc" });
    const text = "Everything queued for Conductor is done: the project page, the Feed icons and the phone fixes are in. Next steps are below.";
    const history = [
      { type: "user_message", content: [{ type: "text", text: "run the queue" }], timestamp: 0, remote_echo: false, is_meta: false },
      { type: "tool_use", tool_name: "mcp__cc_conductor__send_message", input: { text, next_actions: ["Start the release", "Review the open drafts", "Plan the phone round"] }, id: "tu-fin", timestamp: 0, parent_tool_use_id: null },
    ];
    await page.setViewportSize({ width: 900, height: 563 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [sess], get_active_sessions: [sess],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
        send_message: null, context_status: null, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await chatsLoaded(page);
    await openChat(page, "cc-main");
    await page.locator("#session-pane .session-composer").waitFor();
    await page.waitForTimeout(900);
    await hideBanner(page);
    await page.screenshot({ path: path.join(IMG, V188, "finished-project-next-steps.png"), clip: { x: 0, y: 0, width: 900, height: 563 } });
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
    test("0.2.188 The phone's Jarvis Feed shows every project's cards with their icons", async ({ page }) => {
      const tiny = (id: string, sid: string, q: string) => ({ id, event: "question-requested", ts: 0, payload: { session_id: sid, tiny: true, kind: "yes_no", questions: [{ question: q }] } });
      await openJarvis(page, "phone", { icons: true, invoke: { list_pending_prompts: [tiny("t-rg", "rg1", "Import the 14 mail ids?"), tiny("t-cc", "cc3", "Ship the Projects card?"), tiny("t-st", "st1", "Use the fallback font?")] } });
      await page.locator('.cdp-tab[data-key="feed"]').tap();
      await page.locator("#session-pane .fd-row").filter({ hasText: "Import the 14 mail ids?" }).waitFor();
      await page.waitForTimeout(800);
      await hideBanner(page);
      await page.screenshot({ path: path.join(IMG, V188, "phone-feed-project-icons.png") });
    });
  });
});
// 0.2.188 entry added to src/changelog/entries.ts: contract unchanged (reviewed).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.

// 0.2.189: capture-only, gated like the earlier blocks (these write PNGs into src/changelog/img/0.2.189/).
const V189 = "0.2.189";
/** The Android WebView's recorder bridge, handed over before the page boots: only there does Jarvis's phone header carry the mic. */
async function fakeVoiceBridge(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { ConductorVoice: Record<string, unknown> };
    w.ConductorVoice = {
      state: () => JSON.stringify({ bridgeVersion: 2, supported: true, status: "idle", recordingId: null, elapsedMs: 0, error: null, micPermission: true }),
      start: () => '{"ok":true,"result":"started"}', stop: () => '{"ok":true}', list: () => "[]", dismissError: () => '{"ok":true}', openRecorder: () => '{"ok":true}',
    };
  });
}
test.describe("0.2.189 @changelog-assets", () => {
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");

  test("0.2.189 A project's page right column holds the new cards", async ({ page }) => {
    const pv = (id: string, session_id: string, title: string, at: string) => ({ id, slug: `s-${id}`, title, source: "chat", session_id, version: 1, created_at: at, published: null, versions: [], shared: false });
    const html = `<main style="padding:60px;font-family:system-ui"><h1 style="font-size:96px;margin:0">Header options</h1><div style="display:flex;gap:40px;margin-top:60px"><div style="flex:1;height:420px;border-radius:24px;background:#2a2a3a"></div><div style="flex:1;height:420px;border-radius:24px;background:#3a2a4a"></div></div></main>`;
    await openJarvis(page, "desktop", {
      inChats: true, icons: true,
      invoke: {
        list_previews: [pv("p1", "cc2", "Project page additions", "2026-12-30T14:00:00Z"), pv("p2", "cc", "Header options", "2026-12-30T12:00:00Z"), pv("p3", "cc3", "Jarvis Projects card", "2026-12-29T09:00:00Z")],
        get_preview: { id: "p1", slug: "s-p1", title: "x", source: "chat", session_id: "cc", version: 1, created_at: "2026-12-30T14:00:00Z", html },
        render_preview_doc: `data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0;background:#15151e;color:#e0e0e0">${html}</body>`)}`,
      },
    });
    await page.evaluate(async () => { await (await import("/views/sessions/project-page.ts")).openProjectPage("C:/Projects/conductor", "p-cc"); });
    await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
    await page.locator('#session-pane [data-zone="todos"] .td-big').waitFor();
    // The whole page at a window size, so the project's Feed fills the left and the new cards the right.
    await page.setViewportSize({ width: 1120, height: 700 });
    await page.locator('#session-pane [data-zone="feed"] [data-fd-item="ask:cc3/q1"]').waitFor({ timeout: 5000 }).catch(() => {});
    await page.locator('#session-pane [data-zone="nextUp"]').first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(1200);
    await hideBanner(page);
    await page.screenshot({ path: path.join(IMG, V189, "project-page-cards.png"), clip: { x: 0, y: 0, width: 1120, height: 700 } });
  });

  test("0.2.189 The Jarvis Preview header's project picker", async ({ page }) => {
    const MIN = 60_000;
    const at = (min: number) => new Date(Date.now() - min * MIN).toISOString();
    const meta = (id: string, title: string, session_id: string | null, min: number, versions: Array<{ version: number; created_at: string }> = []) => ({
      id, slug: id, title, source: "chat", session_id, version: versions.length + 1, created_at: at(min), versions, shared: false,
    });
    const LIST = [
      meta("earnin-compare", "Earnin compare", "zng-main", 2, [{ version: 1, created_at: at(30) }]),
      meta("besties-live-run", "Besties live run", "hub-sub", 14),
      meta("besties-recap", "Besties recap", "hub-main", 20),
      meta("jarvis-plan", "Jarvis plan", "jarvis", 40),
    ];
    const PANEL = '.sp-panel[data-active="preview"]';
    await mountView(page, {
      invoke: {
        list_previews: LIST,
        get_preview: { ...LIST[0], html: "<p style='font:16px sans-serif;padding:24px'>Earnin compare page</p>", versions: undefined },
        render_preview_doc: "about:blank", get_project_icon: null, get_project_tech: null,
      },
    });
    await mountSessionsLayout(page);
    await page.addStyleTag({ content: ".sb-popover { z-index: 20000 !important; }" });
    await page.evaluate(async (list) => {
      const tauri = (window as unknown as { __TAURI__: { core: { invoke: (cmd: string, args: { id?: string }) => Promise<unknown> } } }).__TAURI__;
      const orig = tauri.core.invoke;
      tauri.core.invoke = (cmd, args) => (cmd === "get_preview"
        ? Promise.resolve({ ...list.find((m) => m.id === args.id), html: "<p style='font:16px sans-serif;padding:24px'>page</p>", versions: undefined })
        : orig(cmd, args));
      const { state } = await import("/views/sessions/state.ts");
      state.sessions = [
        { session_id: "jarvis", name: "Jarvis", kind: "interactive", cwd: "C:/Projects/jarvis", project_id: "p-jv", jarvis: true },
        { session_id: "zng-main", name: "Earnin compare", kind: "interactive", cwd: "C:/Projects/zng-app", project_id: "p-zng" },
        { session_id: "hub-main", name: "Hubbub main", kind: "interactive", cwd: "C:/Projects/hubbub", project_id: "p-hub" },
        { session_id: "hub-sub", name: "Besties live run", kind: "interactive", cwd: "C:/Projects/hubbub", project_id: "p-hub", subchat_of: "hub-main" },
      ] as never;
      const w = window as unknown as { __fab: { setSessionScope(id: string, cwd: string): void }; __preview: { open(id?: string): void } };
      w.__fab.setSessionScope("jarvis", "/p");
      w.__preview.open();
    }, LIST);
    await expect(page.locator(`${PANEL} .pv-name`)).not.toHaveText("No previews yet");
    await page.locator(`${PANEL} .pv-pick-proj`).click();
    await expect(page.locator(".pv-history-popover .pv-proj")).toHaveCount(3);
    await page.waitForTimeout(600);
    await hideBanner(page);
    const boxes = [await page.locator(`${PANEL} .pv-head`).boundingBox(), await page.locator(".pv-history-popover").boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
    await shootUnion(page, boxes, V189, "preview-project-picker", 24);
  });

  test("0.2.189 Another project's question on the Feed is answered there", async ({ page }) => {
    const QUESTION = "Which look for the Projects card?";
    const pending = [{
      id: "q1", event: "question-requested", ts: 0, durable: true,
      payload: { id: "q1", session_id: "cc3", seq: 1, questions: [{ question: QUESTION, options: ["P1 seven slots", "P2 status circles", "P3 work bars"].map((label) => ({ label })) }] },
    }];
    await openJarvis(page, "desktop", {
      inChats: true, icons: true,
      invoke: { list_pending_prompts: pending, respond_question: true, send_message: null, get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null }, confirm_question_rendered: null },
    });
    const item = page.locator('#session-pane [data-fd-item="ask:cc3/q1"]');
    await item.locator(".fd-yn-b").first().waitFor();
    await page.waitForTimeout(800);
    await hideBanner(page);
    await shoot(page, item, V189, "feed-answer-in-place", 12);
  });

  test("0.2.189 Ctrl+O opens the project picker", async ({ page }) => {
    const ALPHA = "C:/Projects/alpha";
    const BETA = "C:/Projects/beta";
    const MAIN = sessionInstance({ session_id: "main-1", name: "CV redesign", pid: 101, cwd: ALPHA, project_id: "p-alpha", busy: false, awaiting: "done" });
    const group = (id: string, p: string, name: string) => ({
      id, path: p, name, parent_segment: null, avatar: { kind: "none" }, tokens_7d: 0, live: 0,
      any_automated: false, last_active_at: null, path_exists: true, worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE, list_instances: [MAIN], get_active_sessions: [MAIN],
        list_projects: [
          { id: "p-alpha", path: ALPHA, name: "alpha", default_model: null, default_effort: null, main_chat_id: "main-1" },
          { id: "p-beta", path: BETA, name: "beta", default_model: null, default_effort: null, main_chat_id: null },
        ],
        list_subchats_on: ["main-1"], list_project_groups: [group("g-alpha", ALPHA, "alpha"), group("g-beta", BETA, "beta")],
        list_claude_md_scopes: [], list_accounts: [], project_last_activity_at: 0, count_ai_todos: 0, resolve_project_account: null, get_history: [],
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null }, context_status: null, list_slash_commands: [], list_auto_accept: [],
      },
    });
    await page.locator(".view-sessions .sessions-layout").waitFor();
    await page.keyboard.press("Control+o");
    const modal = page.locator(".project-picker-modal");
    await modal.waitFor();
    await expect(page.locator(".project-picker-row")).toHaveCount(2);
    await page.waitForTimeout(600);
    await hideBanner(page);
    await shoot(page, modal, V189, "ctrl-o-project-picker", 40);
  });

  test("0.2.189 A sub's back control is the arrow and its project's face in one pill", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, icons: true });
    await openChat(page, "cc1");
    const HEADER = "#session-pane > .session-header";
    await expect(page.locator(`${HEADER} .session-header-lead .sub-back-btn.sub-back-pill .proj-face`)).toBeVisible();
    await page.waitForTimeout(800);
    await hideBanner(page);
    const h = (await page.locator(HEADER).boundingBox())!;
    const w = 760;
    await page.screenshot({ path: path.join(IMG, V189, "sub-back-pill.png"), clip: { x: Math.max(0, h.x), y: Math.max(0, h.y - 6), width: w, height: w / RATIO } });
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
    test("0.2.189 Jarvis's phone header leads with the Record a voice note button", async ({ page }) => {
      await fakeVoiceBridge(page);
      await openJarvis(page, "phone", {});
      const mic = page.locator("#session-pane > .session-header .session-header-lead .voice-note-btn");
      await expect(mic).toBeVisible();
      await page.waitForTimeout(800);
      await hideBanner(page);
      await page.screenshot({ path: path.join(IMG, V189, "phone-voice-note.png"), clip: { x: 0, y: 0, width: 390, height: 244 } });
    });
  });
});
// 0.2.189 entry added to src/changelog/entries.ts: contract unchanged (reviewed).
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing (changelog-assets not run: the project-page.ts edit there is a comment).

// 0.2.190: capture-only, gated like the earlier blocks (these write PNGs into src/changelog/img/0.2.190/).
const V190 = "0.2.190";
test.describe("0.2.190 @changelog-assets", () => {
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");

  test("0.2.190 Another project's permission and masked-entry cards on the Feed", async ({ page }) => {
    const now = Date.now();
    const ask = (id: string, kind: string, title: string, rank: number) => ({
      id: `rg1/${id}`, chat_id: "rg1", project_id: "p-rodge", kind, title, text: "", age_ms: 60_000, rank, topic: id, at_ms: now - 60_000,
      writer: "rg1", source: { source: "card", id }, rank_reason: "ask", focus: null,
    });
    const pending = [
      { id: "q2", event: "permission-requested", ts: 0, durable: true, payload: { id: "q2", session_id: "rg1", seq: 1, tool_name: "Bash", input: { command: "pnpm run triage-import --mail 14", description: "Write 14 mail ids to the vault" } } },
      { id: "s1", event: "secret-requested", ts: 0, durable: true, payload: { id: "s1", session_id: "rg1", label: "Mail token", file: "C:/rodge/.env", key: "MAIL_TOKEN" } },
    ];
    await openJarvis(page, "desktop", {
      inChats: true, icons: true,
      invoke: {
        attention_queue: { items: [ask("q2", "permission", "Permission: Bash", 1), ask("s1", "secret", "Secret: Mail token", 2)] },
        list_pending_prompts: pending, respond_permission: true, respond_secret: true, send_message: null,
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null }, confirm_question_rendered: null,
      },
    });
    const perm = page.locator('#session-pane [data-fd-item="ask:rg1/q2"]');
    const sec = page.locator('#session-pane [data-fd-item="ask:rg1/s1"]');
    await perm.locator(".fd-yn-b").first().waitFor();
    await sec.locator("input.fd-secret-in").waitFor();
    await page.waitForTimeout(800);
    await hideBanner(page);
    const boxes = [await perm.boundingBox(), await sec.boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
    await shootUnion(page, boxes, V190, "feed-permission-secret", 16);
  });

  test("0.2.190 # in Jarvis's box lists projects", async ({ page }) => {
    const projects = [
      { id: "p-cc", path: "C:/Projects/conductor", name: "claude_conductor" },
      { id: "p-rg", path: "C:/Projects/rodge", name: "sir_rodge" },
      { id: "p-st", path: "C:/Projects/site", name: "sirbepy_site" },
    ];
    await openJarvis(page, "desktop", { inChats: true, icons: true, invoke: { list_projects: projects } });
    await page.evaluate(async () => { await (await import("/views/sessions/project-main-chats.ts")).loadProjectMainChats(); });
    const box = page.locator("#session-pane .composer-textarea").first();
    await box.click();
    await box.pressSequentially("the phone shows a blank screen, #");
    const popup = page.locator("#session-pane .caret-popup:not([hidden])").filter({ has: page.locator(".row--project") });
    await popup.locator(".row--project").first().waitFor();
    await page.waitForTimeout(600);
    await hideBanner(page);
    const boxes = [await popup.boundingBox(), await page.locator("#session-pane .composer-textarea").first().boundingBox()].filter((b): b is NonNullable<typeof b> => !!b);
    await shootUnion(page, boxes, V190, "hash-project-picker", 24);
  });
});

// 0.2.191: capture-only, gated like the earlier blocks (these write PNGs into src/changelog/img/0.2.191/).
const V191 = "0.2.191";
test.describe("0.2.191 @changelog-assets", () => {
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");

  const CWD = "C:/Projects/conductor";
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: CWD, project_id: "p-cc" });
  const SUB = sessionInstance({ session_id: "sub-1", name: "Footer sub", pid: 203, cwd: CWD, project_id: "p-cc", subchat_of: "main", busy: false, awaiting: null });
  let n = 0;
  const tool = (tool_name: string, input: Record<string, unknown>, isError = false, id = `t${++n}`) => [
    { type: "tool_use", tool_name, input, id, timestamp: 0, parent_tool_use_id: null },
    { type: "tool_result", tool_use_id: id, output: { type: "text", text: isError ? "exit 1" : "ok" }, is_error: isError, timestamp: 0 },
  ];
  const HISTORY = [
    { type: "user_message", content: [{ type: "text", text: "Build the footer" }], timestamp: 0, remote_echo: false, is_meta: false },
    ...tool("Edit", { file_path: `${CWD}/src/footer.ts`, old_string: "a\nb", new_string: "a\nb\nc\nd\ne" }),
    ...tool("Write", { file_path: `${CWD}/src/footer.css`, content: "one\ntwo\nthree" }),
    ...tool("Bash", { command: "pnpm run typecheck" }),
    ...tool("Bash", { command: "pnpm vitest run tests/footer.test.mjs" }, true),
  ];
  const INVOKE = {
    ...SESSIONS_BASE_INVOKE,
    list_instances: [MAIN, SUB], get_active_sessions: [MAIN, SUB],
    list_subchats_on: ["main"],
    get_project_icon: null, get_project_tech: null,
    load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
    load_dashboard_digest: { events: [] },
    list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
    list_done_history: { subs: [], total: 0 }, list_previews: [],
    get_sub_brief: { brief: { task: "Build the footer with a links row", goal: "The footer matches the mock.", done_when: "Tests pass and it is committed.", kind: "build" } },
    get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
  };

  test("0.2.191 A sub's own dashboard holds its Brief, Changes and Checks", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
    await openChat(page, "sub-1");
    const right = page.locator("#session-pane .cdash-right");
    await right.locator(".cdash-check").first().waitFor();
    await page.waitForTimeout(1200);
    await hideBanner(page);
    const top = (await right.locator(".cdash-brief").boundingBox())!;
    const last = (await right.locator(".cdash-check").last().boundingBox())!;
    await shootUnion(page, [{ x: top.x, y: top.y, width: top.width, height: last.y + last.height - top.y }], V191, "sub-dashboard", 24);
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

    test("0.2.191 The phone's main chat is three tabs with no bottom bar", async ({ page }) => {
      const send = (input: Record<string, unknown>, id: string) => [
        { type: "tool_use", tool_name: "mcp__cc_conductor__send_message", input, id, timestamp: 0, parent_tool_use_id: null },
        { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
      ];
      const mainHistory = [
        { type: "user_message", content: [{ type: "text", text: "do it, and tell me what you need" }], timestamp: 0 },
        ...send({ kind: "blocker", verdict: "Needs a pairing code", tone: "bad", text: "The test phone is not paired yet." }, "m1"),
      ];
      await mountViewPhone(page, { view: "sessions", invoke: { ...INVOKE, load_history_page: { events: mainHistory, oldest_seq: 0, newest_seq: mainHistory.length, has_more: false } } });
      await openChat(page, "main");
      await page.locator("#session-pane .session-composer").waitFor();
      await page.locator("#session-pane .cdash-left .fd-row").first().waitFor().catch(() => {});
      await expect(page.locator("#session-pane .cdp-tab")).toHaveCount(3);
      await page.waitForTimeout(800);
      await hideBanner(page);
      await page.screenshot({ path: path.join(IMG, V191, "phone-tabs.png"), clip: { x: 0, y: 0, width: 390, height: 244 } });
    });

    test("0.2.191 A phone setting can be changed from the phone", async ({ page }) => {
      await mountViewPhone(page, {
        view: "settings-appearance",
        invoke: { get_settings: { theme: "void" }, set_setting: (p?: Record<string, unknown>) => ({ ok: true, value: p?.["value"] }), save_settings: null },
      });
      await page.locator(".view-settings-appearance .tp-option").first().waitFor();
      await page.waitForTimeout(800);
      await hideBanner(page);
      await page.screenshot({ path: path.join(IMG, V191, "phone-settings.png"), clip: { x: 0, y: 338, width: 390, height: 244 } });
    });
  });
});
// 0.2.191 entry added to src/changelog/entries.ts: contract unchanged (reviewed).

// 0.2.192: capture-only, gated like the earlier blocks (writes a PNG into src/changelog/img/0.2.192/).
const V192 = "0.2.192";
test.describe("0.2.192 @changelog-assets", () => {
  test.skip(!process.env.CC_CHANGELOG_SHOTS, "capture-only, run it with CC_CHANGELOG_SHOTS=1");

  test("0.2.192 The Usage card is account cards with a ring per limit", async ({ page }) => {
    const now = Date.now();
    const inHours = (h: number): string => new Date(now + h * 3_600_000).toISOString();
    const snap = (five: number, seven: number, fiveIn: number, sevenIn: number) => ({
      captured_at: new Date(now).toISOString(),
      five_hour: { utilization: five, resets_at: inHours(fiveIn) },
      seven_day: { utilization: seven, resets_at: inHours(sevenIn) },
    });
    const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
    await openJarvis(page, "desktop", {
      inChats: true,
      invoke: {
        list_accounts: [
          { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" },
          { ...base, id: "acc-work", label: "work", colour: "#f59e0b", icon: "briefcase", kind: "subscription" },
        ],
        get_usage_map: { "acc-personal": snap(38, 15, 2.2, 114), "acc-work": snap(71, 48, 0.8, 64) },
        get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} },
        get_auth_state_map: {},
      },
    });
    const zone = page.locator('#session-pane .cdash-right [data-zone="usage"]');
    await zone.locator(".ug-acct .ug-ring").first().waitFor();
    await page.waitForTimeout(1200);
    await hideBanner(page);
    await shoot(page, zone, V192, "usage-card", 16);
  });
});
// 0.2.192 entry added to src/changelog/entries.ts: contract unchanged (reviewed).
