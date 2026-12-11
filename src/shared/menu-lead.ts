// The leading button of a view header. The desktop keeps its burger; the phone has none
// (Joe 2026-12-11: the bottom bar, shared/phone-nav.ts, is the navigation there), so a
// screen that is a top-level stop draws nothing, and one that hangs off another
// (Skills and Characters off Settings) draws a way back to its parent instead.

import { html, nothing, type TemplateResult } from "lit-html";
import { showView } from "./navigation";
import { openSidemenu } from "./sidemenu";
import { isRemote } from "./transport";

export function menuLead(opts: { backTo?: string } = {}): TemplateResult | typeof nothing {
  if (!isRemote()) {
    return html`<button class="icon-btn burger" title="Menu" data-burger="true" @click=${openSidemenu}><i class="ph ph-list"></i></button>`;
  }
  const to = opts.backTo;
  if (!to) return nothing;
  return html`<button class="icon-btn menu-lead-back" title="Back" aria-label="Back" @click=${() => showView(to)}><i class="ph ph-arrow-left"></i></button>`;
}
