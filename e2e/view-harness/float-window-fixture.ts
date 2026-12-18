import type { Page } from "@playwright/test";

// The float-window harness scene: the real component (src/shared/float-window) over a list that looks like
// the Plan card's, in the shape of the agreed page docs/design/open-sub-under-row.html (section E). The Plan
// card is NOT wired to it (that is a later round); these rows only stand in for it, using the Plan card's own
// classes so the window sits under a line that looks like the real one.
//
// Desktop: a dashed 840 x 780 stage with a Feed block, the next card and the list at x 428, as the agreed
// page draws it. Phone: the same list in a fixed 360 px column, the sheet opening over it.

export type FloatMode = "windows" | "sheet";

export interface FloatFixtureApi {
  open(key: string, how?: { jump?: boolean }): void;
  close(key: string): void;
  keys(): string[];
  front(): string | null;
  isOpen(key: string): boolean;
  elementOf(key: string): HTMLElement | null;
}

declare global {
  interface Window { __fw?: { api: FloatFixtureApi; stage: HTMLElement; focusBack: string[] } }
}

export async function mountFloatFixture(page: Page, mode: FloatMode): Promise<void> {
  await page.evaluate(async (m) => {
    await import("/views/sessions/chat-dashboard/chat-dashboard.css");
    await import("/views/sessions/chat-dashboard/features-card.css");
    const { createFloatWindows } = await import("/shared/float-window/float-window.ts");

    const ROWS: Array<{ k: string; t: string; ago?: string; q?: boolean; icon: string; st: string; section: string }> = [
      { k: "r0", t: "Plan card", ago: "21h", icon: "lightbulb", st: "working", section: "Running" },
      { k: "r1", t: "Mac plan grouping r1 daemon plan line", ago: "23m", icon: "lightbulb", st: "working", section: "" },
      { k: "r2", t: "Mac plan grouping r2 client plan line", q: true, icon: "lightbulb", st: "queued", section: "Queued" },
      { k: "qcut", t: "Question card narrow submit cutoff", q: true, icon: "chats-circle", st: "queued", section: "" },
      { k: "f2", t: "Mac preview fix2 fullscreen refresh", ago: "24m", icon: "code", st: "done", section: "Today" },
      { k: "f1", t: "Mac preview fix1 host serves card pictures", ago: "24m", icon: "code", st: "done", section: "" },
      { k: "dg", t: "Plan card mac grouping diagnosis", ago: "1h", icon: "lightbulb", st: "done", section: "" },
    ];
    const STEPS = [
      ["Read subchats docs and sub_view", "done"], ["Stamp plan_line on the sub row at spawn", "done"],
      ["Carry plan_line on list, events and done history", "active"], ["Mirror plan_line to paired machines", "pending"],
      ["Regenerate the ipc types", "pending"], ["Tests: spawn, list, mirror, history", "pending"],
    ];
    const QUEUED_STEPS = [
      ["Reproduce the cut-off at 480 to 900 px", "pending"], ["Find what covers Send", "pending"],
      ["End the question page where the rail starts", "pending"], ["Spec with hit-test probes on Send", "pending"],
    ];
    const DONE_STEPS: string[][] = [["Read the brief", "done"], ["Build it", "done"], ["Tests and commit", "done"]];
    const VIEWS: Array<[string, string, string]> = [
      ["steps", "list-checks", "Steps"], ["chat", "chat-text", "Chat"], ["previews", "monitor-play", "Previews"],
      ["images", "image", "Images"], ["questions", "chat-circle-dots", "Questions"],
    ];

    const style = document.createElement("style");
    style.textContent = `
      .fx-stage { position: relative; width: 840px; height: 780px; border: 1px dashed var(--color-border); border-radius: 12px; overflow: clip; }
      .fx-c { position: absolute; left: 12px; width: 400px; display: grid; place-items: center; box-sizing: border-box; border-radius: 10px; border: 1px solid var(--color-border); background: var(--color-surface); font-size: 12px; color: var(--color-text-muted); }
      .fx-card { position: absolute; left: 428px; top: 12px; width: 400px; box-sizing: border-box; padding: 6px 12px 10px; border: 1px solid var(--color-border); border-radius: 10px; background: var(--color-surface); }
      .fx-phone { position: fixed; inset: 0; z-index: 400; background: var(--color-background); }
      .fx-phone .fx-card { position: static; width: 344px; margin: 8px; }
      .fx-list { display: flex; flex-direction: column; margin: 0 -6px; }
      .fx-sec { padding: 8px 8px 4px; font-size: 11px; font-weight: 600; letter-spacing: .09em; text-transform: uppercase; color: var(--color-text-muted); }
      .fx-row { position: relative; display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 3px 6px 3px 8px; border-radius: 8px; cursor: pointer; box-sizing: border-box; font-size: 13px; color: var(--color-text-muted); }
      .fx-row:hover, .fx-row.is-open { color: var(--color-text); background: color-mix(in srgb, var(--color-text) 6%, transparent); }
      .fx-t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .fx-i { flex: none; font-size: 15px; }
      .fx-i[data-st="working"] { color: var(--st-working); }
      .fx-i[data-st="done"] { color: var(--st-done); }
      .fx-ago { flex: none; width: 31px; text-align: right; font-size: 11.5px; }
      .fx-body { display: flex; flex-direction: column; height: 100%; }
      .fx-body .pf-box { flex: 1; min-height: 0; padding: 0 4px 0 10px; background: color-mix(in srgb, var(--color-background) 40%, var(--color-surface)); }
      .fx-body .pf-in { height: 100%; }
      .fx-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; height: 100%; font-size: 12.5px; color: var(--color-text-muted); }
      .fx-empty i { font-size: 22px; opacity: .7; }
      .fx-msg { margin: 10px 4px 10px 0; padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 8px; background: var(--color-surface); font-size: 12.5px; line-height: 1.5; color: var(--color-text); }
    `;
    document.head.appendChild(style);

    const host = document.createElement("div");
    host.id = "fx-host";
    const card = document.createElement("div");
    card.className = "fx-card";
    card.innerHTML = `<div class="fx-list">${ROWS.map((r) =>
      `${r.section ? `<div class="fx-sec">${r.section}</div>` : ""}` +
      `<div class="fx-row" role="button" tabindex="0" data-row="${r.k}"><span class="fx-t">${r.t}</span>` +
      `<i class="ph ph-${r.icon} fx-i" data-st="${r.st}"></i><span class="fx-ago">${r.q ? `<i class="ph ph-arrow-bend-left-up"></i>` : r.ago}</span></div>`).join("")}</div>`;
    let stage: HTMLElement;
    if (m === "windows") {
      host.className = "fx-stage";
      host.innerHTML = `<div class="fx-c" style="top:12px;height:240px">Feed</div><div class="fx-c" style="top:264px;height:160px">The next dashboard card</div>`;
      stage = host;
    } else {
      host.className = "fx-phone";
      stage = host;
    }
    host.appendChild(card);
    document.body.appendChild(host);
    // Over the app, which boots behind it, at a place that never moves between runs.
    if (m === "windows") host.style.cssText = "position:fixed;left:12px;top:12px;z-index:300;background:var(--color-background)";

    const rowOf = (k: string) => card.querySelector<HTMLElement>(`[data-row="${k}"]`)!;
    const subOf = (k: string) => {
      const r = ROWS.find((x) => x.k === k)!;
      return { r, st: r.st, name: r.t.toLowerCase().replace(/[^a-z0-9]+/g, "-") };
    };
    const stepList = (steps: string[][], finished: boolean) => `<div class="cdash-steps pf-steps">${steps.map(([t, s]) => {
      const left = finished && (s === "pending" || s === "active");
      const ic = left ? "ph-circle-dashed" : ({ done: "ph-check-circle", active: "ph-circle-notch", pending: "ph-circle" } as Record<string, string>)[s!];
      return `<div class="cdash-step cdash-step--${left ? "left" : s}"><i class="ph ${ic}"></i><span class="cdash-step-b"><span class="cdash-step-l">${t}</span></span></div>`;
    }).join("")}</div>`;
    const scroll = (inner: string) => `<div class="pf-stepsview"><div class="pf-scroll">${inner}</div></div>`;

    const describe = (key: string, tab: string | null) => {
      const { r, st, name } = subOf(key);
      const view = tab ?? "steps";
      const own = view === "steps" || view === "chat";
      let inner: string;
      if (view === "steps") inner = scroll(stepList(st === "done" ? DONE_STEPS : st === "queued" ? (key === "qcut" ? QUEUED_STEPS : DONE_STEPS.map((s) => [s[0]!, "pending"])) : STEPS, st === "done"));
      else if (view === "chat") inner = st === "queued" ? scroll(`<div class="fx-msg">Sent to it when it starts: ${r.t}.</div>`) : `<div class="fx-empty"><span>The sub's transcript</span></div>`;
      else inner = `<div class="fx-empty"><i class="ph ph-image"></i><span>Nothing here yet.</span></div>`;
      let foot = "";
      if (own) {
        foot = st === "queued"
          ? `<div class="pf-foot"><button type="button" class="pf-btn mk-wait" data-fx="wait"><i class="ph ph-arrow-bend-left-up"></i><span>Starts after <b>Plan card</b></span></button></div>`
          : st === "done"
            ? `<div class="pf-foot"><span class="pf-btn is-static"><i class="ph ph-check-circle"></i>Finished</span><span class="pf-sp"></span><button type="button" class="pf-btn"><i class="ph ph-arrow-square-out"></i>Open chat</button></div>`
            : `<div class="pf-foot"><span style="font-size:12px;color:var(--color-text-muted)">The sub's own message box</span></div>`;
      }
      const body = document.createElement("div");
      body.className = "fx-body";
      body.innerHTML = `<div class="pf-box"><div class="pf-in">${inner}</div></div>${foot}`;
      body.querySelector("[data-fx=wait]")?.addEventListener("click", () => api.open("r0", { jump: true }));
      return {
        title: name, icon: r.icon, state: st === "done" ? "done" : st === "working" ? "working" : "queued",
        tabs: VIEWS.map(([id, ic, label]) => ({ id, label, icon: ic, dim: id !== "steps" && id !== "chat" })), tab: view, body,
      };
    };

    const focusBack: string[] = [];
    const api = createFloatWindows({
      mode: m,
      stage: m === "windows" ? stage : undefined,
      describe,
      anchorOf: (key) => {
        if (m !== "windows") return null;
        const sr = stage.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        const rr = rowOf(key).getBoundingClientRect();
        return { x: cr.left - sr.left - stage.clientLeft, y: rr.bottom - sr.top - stage.clientTop + 8 };
      },
      onChange: (keys) => { for (const row of card.querySelectorAll<HTMLElement>(".fx-row")) row.classList.toggle("is-open", keys.includes(row.dataset.row!)); },
      focusBack: (key) => { focusBack.push(key); rowOf(key).focus({ preventScroll: true }); },
    });
    card.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".fx-row");
      if (row) api.open(row.dataset.row!);
    });
    window.__fw = { api: api as unknown as FloatFixtureApi, stage, focusBack };
  }, mode);
}
