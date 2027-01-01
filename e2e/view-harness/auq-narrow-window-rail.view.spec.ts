// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// asserts: src/views/sessions/permission-modal-shell.css, src/views/sessions/split-panels/split.ts, src/views/sessions/split-panels/split.css
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe, 2026-12-18: "the submit button is cutoff here". In a desktop window under 769px wide the question
// card takes the phone's fullscreen rule (position:fixed; inset:0), which spans the whole window, but the
// desktop's right rail (.sp-strip, 44px, painted over the pane) still sits on top of its right edge: the
// text and option rows ran under the rail and the Send button was clipped to a sliver. The card must end
// where the rail starts, at every width from 480 up, and a window wide enough for the plain composer
// layout (900) is the reference the narrower ones are held to.

const SESSION = sessionInstance();
const SHORT = [480, 585, 640, 900];

const QUESTIONS = [{
  question: "UI and effects are in the live game. All fonts, colours and sizes sit in `STYLE`, all effect numbers in `VFX_TUNING`, in one block above `CONTENT`.\n\nChanging one value changed the look (pink bubble test). Frame times are unchanged with effects on. Effects are deliberately faint; dust by day is hard to see.\n\n**Not tested:** a real phone and the 900 by 790 layout.\n\nDoes this look fit the dream, or should something change?",
  header: "Look",
  domain: "ux",
  preview: `<div style="display:flex;gap:16px;padding:12px;background:var(--color-surface);color:var(--color-text);width:720px"><div style="flex:none;width:300px;height:120px;background:#5a3c64"></div><div style="flex:none;width:300px;height:120px;background:#3c5a64"></div></div>`,
  options: [
    { label: "Good", description: "Keep it as is; spec has the full list of knobs." },
    { label: "Change something", description: "Tell me what to tune (a STYLE colour, effect strength)." },
  ],
}];

async function mountAt(page: Page, width: number): Promise<void> {
  // Mounted wide, then narrowed: the desktop rail is built once at mount (fab-dial.ts's usesSplit), so a window
  // dragged under 769px keeps it, which is how Joe met this. A window opened that narrow has no rail at all.
  await page.setViewportSize({ width: 1100, height: 760 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
  await page.evaluate(async (q) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: q as never });
  }, QUESTIONS);
  await page.locator(".prompt-card").waitFor();
  await page.setViewportSize({ width, height: 760 });
  await page.waitForTimeout(700);
}

interface Geo {
  vw: number;
  scrollW: number;
  card: { left: number; right: number };
  rail: { left: number } | null;
  send: { left: number; right: number; top: number; bottom: number };
  hit: { atRightEdge: boolean; atCentre: boolean };
  optRight: number;
  textRight: number;
  textOverflow: number;
}

async function geometry(page: Page): Promise<Geo> {
  return page.evaluate(() => {
    const r = (el: Element) => el.getBoundingClientRect();
    const card = r(document.querySelector(".prompt-card")!);
    const strip = document.querySelector(".sp-strip");
    const sendEl = document.querySelector(".prompt-card__answer-bar .prompt-answer-send")!;
    const send = r(sendEl);
    const at = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return !!el && (el === sendEl || sendEl.contains(el));
    };
    const cy = (send.top + send.bottom) / 2;
    const panel = document.querySelector(".prompt-panel.is-active")!;
    const text = panel.querySelector(".prompt-ctx__text, .prompt-q__text")!;
    const opt = panel.querySelector(".prompt-opt")!;
    return {
      vw: window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
      card: { left: card.left, right: card.right },
      rail: strip ? { left: r(strip).left } : null,
      send: { left: send.left, right: send.right, top: send.top, bottom: send.bottom },
      hit: { atRightEdge: at(send.right - 2, cy), atCentre: at((send.left + send.right) / 2, cy) },
      optRight: r(opt).right,
      textRight: Math.max(...[...text.querySelectorAll("p, code")].map((n) => r(n).right)),
      textOverflow: text.scrollWidth - text.clientWidth,
    };
  });
}

for (const width of SHORT) {
  test(`desktop ${width}px with the rail: the card ends at the rail and Send is whole and clickable`, async ({ page }) => {
    await mountAt(page, width);
    const g = await geometry(page);
    await capture(page, `auq-narrow-rail-${width}`);

    expect(g.rail, "the right rail is drawn").not.toBeNull();
    // The card stops where the rail starts (1px: the rail's own left border).
    expect(g.card.right).toBeLessThanOrEqual(g.rail!.left + 1);
    expect(g.send.right).toBeLessThanOrEqual(g.card.right);
    expect(g.send.left).toBeGreaterThanOrEqual(g.card.left);
    expect(g.send.right).toBeLessThanOrEqual(g.vw);
    // Pixel probe: the point just inside Send's right edge still lands on Send (the rail is not over it).
    expect(g.hit.atRightEdge).toBe(true);
    expect(g.hit.atCentre).toBe(true);
    // The option rows and the wrapped text end inside the card, and nothing scrolls sideways.
    expect(g.optRight).toBeLessThanOrEqual(g.card.right);
    expect(g.textRight).toBeLessThanOrEqual(g.card.right);
    expect(g.textOverflow).toBeLessThanOrEqual(1);
    expect(g.scrollW).toBeLessThanOrEqual(g.vw);
  });
}

test.describe("phone 360px: no rail, Send is visible and takes a real tap", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 760 } });

  test("Send sits inside the viewport and a touch lands on it", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 760 });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [SESSION], get_active_sessions: [SESSION] },
    });
    await openChat(page, SESSION.session_id);
    await waitForPaneSettled(page);
    await page.evaluate(async (q) => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        questions: q as never,
        submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip",
        onSubmit: () => {}, onCancel: () => {},
      });
    }, QUESTIONS);
    await page.locator(".prompt-card").waitFor();
    await page.waitForTimeout(500);
    await page.locator(".prompt-opt").first().tap();
    await capture(page, "auq-narrow-rail-phone-360");

    const g = await geometry(page);
    expect(g.rail).toBeNull();
    // No rail width on the phone's pane (the kit's pane windows write 0px there), else the fullscreen page would be inset by it.
    const dock = await page.evaluate(() => document.querySelector<HTMLElement>(".session-pane")!.style.getPropertyValue("--pw-dock-r"));
    expect(parseFloat(dock || "0")).toBe(0);
    expect(g.card.right).toBeLessThanOrEqual(g.vw);
    expect(g.send.right).toBeLessThanOrEqual(g.vw);
    expect(g.send.left).toBeGreaterThanOrEqual(0);
    expect(g.hit.atRightEdge).toBe(true);
    // A real touch (CDP) on the centre of Send reaches the button.
    const send = page.locator(".prompt-card__answer-bar .prompt-answer-send");
    const box = (await send.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    const landed = page.evaluate(() => new Promise<boolean>((resolve) => {
      const el = document.querySelector(".prompt-card__answer-bar .prompt-answer-send")!;
      el.addEventListener("pointerdown", () => resolve(true), { once: true, capture: true });
      setTimeout(() => resolve(false), 2000);
    }));
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(await landed).toBe(true);
  });
});
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
