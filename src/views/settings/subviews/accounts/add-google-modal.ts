// Add the Google (Antigravity) account: no key, no label. The card says what the add
// does and warns in plain words (Google's terms, client projects), then one click asks
// the daemon to start `agy` once and read the account's models. `agy` keeps its own
// login, so nothing is typed here. Same modal shell as the API-credit add.

import { html } from "lit-html";
import { unsafeHTML } from "lit-html/directives/unsafe-html.js";
import { PROVIDER_META, billedAsHtml } from "../../../../shared/provider-meta";
import { api } from "../../../../shared/api";
import type { Account } from "../../../../shared/api";
import { openKeyModal } from "./add-api-credit-modal";

const WHAT =
  "Chats on this account run Google's Antigravity program (agy) under your own Google sign-in. " +
  "If you have not signed in yet, run agy in a terminal first.";
const TERMS =
  "Google's terms apply to this use of your plan. Only the unmodified agy program runs, and Conductor never reads its login.";
const CLIENT =
  "In a client's project this sends the client's code to your personal Google plan.";

/** Resolves with the new account, or `null` when the modal closes without one. */
export function openAddGoogleModal(): Promise<Account | null> {
  return openKeyModal<Account | null>({
    ariaLabel: "Add Google account",
    headerHtml: html`<i class=${PROVIDER_META.google.icon}></i><h3>Add Google account <span class="mp-exp">experimental</span></h3>`,
    saveClass: "agm-save-btn",
    idleLabel: "Add account",
    busyLabel: "Adding",
    focusSelector: ".agm-save-btn",
    cancelled: null,
    bodyHtml: () => html`
      <p>${WHAT}</p>
      <p class="mp-bill-line">${unsafeHTML(billedAsHtml(PROVIDER_META.google.badge))}</p>
      <p>${TERMS}</p>
      <p>${CLIENT}</p>`,
    filled: () => true,
    save: () => api.harnessAddGoogle(),
    wipe: () => {},
  });
}
