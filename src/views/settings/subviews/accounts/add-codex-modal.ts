// Add the ChatGPT (Codex) account: no key, no label. The same card as the Google add
// (add-google-modal.ts): what the add does, then the plain-words warnings (OpenAI's terms,
// client projects). Codex keeps its own login, which happens in a terminal (`codex login`),
// so nothing is typed here. Wording: docs/design/codex-ui/decisions.md.

import { html } from "lit-html";
import { unsafeHTML } from "lit-html/directives/unsafe-html.js";
import { PROVIDER_META, billedAsHtml } from "../../../../shared/provider-meta";
import { api } from "../../../../shared/api";
import type { Account } from "../../../../shared/api";
import { openKeyModal } from "./add-api-credit-modal";

const WHAT =
  "Chats on this account run OpenAI's Codex program under your own ChatGPT sign-in. " +
  "If you have not signed in yet, run codex login in a terminal first.";
const TERMS =
  "OpenAI's terms apply to this use of your plan. Only the unmodified Codex program runs, and Conductor never reads its login.";
const CLIENT =
  "In a client's project this sends the client's code to your personal ChatGPT plan.";

/** Resolves with the new account, or `null` when the modal closes without one. */
export function openAddCodexModal(): Promise<Account | null> {
  return openKeyModal<Account | null>({
    ariaLabel: "Add ChatGPT account",
    headerHtml: html`<i class=${PROVIDER_META.codex.icon}></i><h3>Add ChatGPT account <span class="mp-exp">experimental</span></h3>`,
    saveClass: "acx-save-btn",
    idleLabel: "Add account",
    busyLabel: "Adding",
    focusSelector: ".acx-save-btn",
    cancelled: null,
    bodyHtml: () => html`
      <p>${WHAT}</p>
      <p class="mp-bill-line">${unsafeHTML(billedAsHtml(PROVIDER_META.codex.badge))}</p>
      <p>${TERMS}</p>
      <p>${CLIENT}</p>`,
    filled: () => true,
    save: () => api.harnessAddCodex(),
    wipe: () => {},
  });
}
