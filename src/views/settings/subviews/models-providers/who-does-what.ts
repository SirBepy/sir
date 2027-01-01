// The markup of Settings > Models & effort (models-page.ts): the For dropdown,
// the Every job strip, the one models table, the offered-models fold, and the
// side panel for a row's limit and range. The mount lives in models-providers.ts.

import { html } from "lit-html";
import { PAYMENT_GROUPS } from "../../../../shared/routing-rules";

/** What the page keeps once it is mounted. */
export interface WhoHandle {
  /** Settles once accounts and rules are loaded and the table is drawn (or the load failed and said so). */
  ready: Promise<void>;
  dispose: () => void;
}

export interface WhoTemplateOpts {
  /** The payment group the page opens on. */
  group: string;
  /** The phone: model and effort change here, everything else on the page says it is changed on the PC. */
  remote: boolean;
}

export function whoTemplate(opts: WhoTemplateOpts) {
  return html`
    <div class="mp-toprow">
      <p class="acc-explainer">What every chat and job runs on, one row each, changed in place. The caret opens the rarer parts: what happens at its limit, and how far the main chat may move it. A job left on "Same as main chat" runs on the account of the chat that started it; pick a Google account on a job (Build is the one that writes code) to run those subs on Gemini. The push gate and the chats you talk to stay on Claude.</p>
      <label class="mp-for">For <cc-select id="mp-for" aria-label="Payment group">${PAYMENT_GROUPS.map((g) => html`<option value=${g.id} ?selected=${g.id === opts.group}>${g.label}</option>`)}</cc-select></label>
    </div>
    ${opts.remote ? html`<p class="hint mp-ro-hint"><i class="ph ph-desktop"></i> Model and effort change here. The account, limits, the Every job strip and the offered models are changed only on the PC.</p>` : ""}
    <div class="mp-bulk" id="mp-bulk-${opts.group}" role="group" aria-label="Set every job"><span class="v-skeleton mp-skel mp-skel-bulk"></span></div>
    <div class="mp-tbl" id="mp-tbl" role="table" aria-label="Account, model and effort per chat and job"></div>
    <div class="mp-offer" id="mp-offer">
      <button type="button" class="mp-offer-head" id="mp-offer-toggle" aria-expanded="false" aria-controls="mp-offer-fold">
        <i class="ph ph-caret-right mp-offer-caret"></i>
        <span><b>Models offered in the New chat picker</b><small id="mp-offer-sum"></small></span>
      </button>
      <div class="mp-fold" id="mp-offer-fold"><div>
        <div class="mp-offer-body">
          <input type="text" class="kit-select mp-offer-input" id="mp-offer-input" aria-label="Models offered in the New chat picker" placeholder="haiku, sonnet, opus" autocomplete="off" spellcheck="false" disabled>
          <p class="hint">Comma-separated. These are also the models the rows above offer.</p>
        </div>
      </div></div>
    </div>
    <div class="mp-foot"><i class="ph ph-info"></i> Helpers a chat starts inside itself use that chat's account.</div>`;
}

/** The slide-over that edits one role; a sibling of the page so the page can go inert behind it. */
export function sheetTemplate() {
  return html`
    <div class="mp-sheet" id="mp-sheet" aria-hidden="true" inert role="dialog" aria-label="Role settings">
      <div class="view-header">
        <button class="icon-btn" id="mp-sh-back" title="Back" aria-label="Back"><i class="ph ph-arrow-left"></i></button>
        <div class="hd"><span class="mp-rb" id="mp-sh-rb"></span><div><h2 id="mp-sh-title"></h2><small id="mp-sh-sub"></small></div></div>
      </div>
      <div class="view-body"><div class="view-body-inner mp-inner mp-inner-narrow">
        <div class="mp-scope" id="mp-sh-scope"></div>
        <div id="mp-sh-body"></div>
      </div></div>
      <div class="mp-sheet-foot">
        <button class="btn-secondary" id="mp-sh-reset"><i class="ph ph-arrow-counter-clockwise"></i> Reset to default</button>
        <button class="btn-primary" id="mp-sh-done">Done</button>
      </div>
    </div>`;
}
