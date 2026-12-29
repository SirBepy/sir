// The one Add account modal of Settings > Accounts. Its first field is the
// Account kind; below it comes that kind's own form (an API key, an endpoint's
// URL and key, or nothing but the program's terms), then the name, icon and
// colour every kind sets when it is added. The shell is the edit-account
// modal's (aem-*), and the pickers are its appearance picker.
//
// A Claude plan hands off to the sign-in wizard with the name, icon and colour
// already chosen. Every other kind is created by its own command, and the name
// and look are written right after with update_account (one store for every
// kind). The phone offers only the Claude kinds: a key never crosses that link.

import type { Account } from "../../../../shared/api";
import { api } from "../../../../shared/api";
import type { EndpointPreset } from "../../../../types/ipc.generated";
import { escapeHtml } from "../../../../shared/escape-html";
import { isCodexAccount, isGoogleAccount } from "../../../../shared/account-chip";
import { BILLING, PROVIDER_META, billedAsHtml, providerMarkName, type ProviderId } from "../../../../shared/provider-meta";
import { registerOverlayBack } from "../../../../shared/back-button";
import { lockInputToHost } from "../../../../shared/modal-input-lock";
import { showToast } from "../../../../shared/toast";
import { renderAppearancePicker, type AppearanceState } from "./appearance-picker";
import { COLOUR_POOL, ICON_POOL, pickAvailableIcon } from "./wizard-logic";
import { openAddAccountWizard } from "./add-account-wizard";
import { addEndpointFromFields, bindEndpointTest, endpointFieldsFilled, endpointFieldsHtml, wipeEndpointKey } from "../models-providers/provider-modals";
import "../../../../shared/cc-select/cc-select";
import "../../../../shared/account-chip.css";
import "../../../../shared/billing-chip.css";
import "../../../../shared/api-key-modal.css";
import "../models-providers/models-providers.css";
import "./edit-account-modal.css";
import "./add-account-modal.css";

export type AddKind = "subscription" | "api_credit" | "codex" | "google" | EndpointPreset;

export interface KindSpec {
  kind: AddKind;
  group: "Claude" | "Other companies";
  /** The dropdown's text. */
  option: string;
  provider: ProviderId;
  /** The sentence after "Billed as"; the billing label's own when absent. */
  billed?: string;
}

export const ADD_KINDS: readonly KindSpec[] = [
  { kind: "subscription", group: "Claude", option: "Claude plan (Pro or Max sign-in)", provider: "claude", billed: "A terminal opens for Claude's sign-in. Chats use your plan's usage limits." },
  { kind: "api_credit", group: "Claude", option: "Claude API credit (your Max plan's monthly credit)", provider: "api_credit", billed: "Paste an API key. Chats on it use your Max plan's monthly API credit instead of your plan limits, then stop. Only chats you start on it use it." },
  { kind: "codex", group: "Other companies", option: "ChatGPT (signs in through Codex)", provider: "codex", billed: "Uses your ChatGPT plan through the Codex program on this PC. One ChatGPT account at a time." },
  { kind: "google", group: "Other companies", option: "Google (signs in through Antigravity)", provider: "google", billed: "Uses your Google plan through the Antigravity program (agy) on this PC. One Google account at a time." },
  { kind: "kimi_code", group: "Other companies", option: "Kimi Code", provider: "kimi_code" },
  { kind: "deepseek", group: "Other companies", option: "DeepSeek", provider: "deepseek" },
  { kind: "openrouter", group: "Other companies", option: "OpenRouter", provider: "openrouter" },
  { kind: "custom", group: "Other companies", option: "Custom endpoint", provider: "custom" },
];

const specOf = (kind: AddKind): KindSpec => ADD_KINDS.find((k) => k.kind === kind)!;
const isEndpointKind = (kind: AddKind): kind is EndpointPreset =>
  kind === "kimi_code" || kind === "deepseek" || kind === "openrouter" || kind === "custom";

export interface AddContext {
  accounts: readonly Account[];
  /** The phone: only the Claude kinds, and only the plan can be added there. */
  remote: boolean;
  codexInstalled: boolean;
  agyInstalled: boolean;
}

/** The kinds the dropdown lists here: the phone lists only Claude's. */
export function kindsFor(ctx: Pick<AddContext, "remote">): KindSpec[] {
  return ADD_KINDS.filter((k) => !ctx.remote || k.group === "Claude");
}

/** Why a listed kind cannot be added right now (drawn dimmed with this reason), or null. */
export function kindBlocked(kind: AddKind, ctx: AddContext): string | null {
  if (ctx.remote && kind !== "subscription") return "add it on the PC";
  if (kind === "codex") {
    if (ctx.accounts.some(isCodexAccount)) return "already added";
    if (!ctx.codexInstalled) return "install Codex on this PC first";
  }
  if (kind === "google") {
    if (ctx.accounts.some(isGoogleAccount)) return "already added";
    if (!ctx.agyInstalled) return "install Antigravity (agy) on this PC first";
  }
  return null;
}

export interface AddLook extends AppearanceState {
  label: string;
}

/** What a kind's form starts with: a Claude plan an unused icon and no name (it is
 * the user's to say, Personal or Work); every other kind its provider's name, mark and colour. */
export function defaultLook(kind: AddKind, accounts: readonly Pick<Account, "icon">[]): AddLook {
  if (kind === "subscription") {
    return { label: "", icon: pickAvailableIcon(ICON_POOL, accounts.map((a) => a.icon)), colour: COLOUR_POOL[0]! };
  }
  const provider = specOf(kind).provider;
  const meta = PROVIDER_META[provider];
  return { label: kind === "api_credit" ? "API credit" : meta.label, icon: providerMarkName(provider), colour: meta.colour };
}

/** The icon grid of a kind: a provider's own mark first, then the shared pool. */
export function iconChoices(kind: AddKind): string[] {
  if (kind === "subscription") return [...ICON_POOL];
  const mark = providerMarkName(specOf(kind).provider);
  return [mark, ...ICON_POOL.filter((i) => i !== mark)];
}

/** The fields update_account must write after a kind's own add, or null when the
 * new account already reads as picked. Keeping the provider's mark writes no icon,
 * so the account keeps the mark's own weight (`ph-fill`). */
export function lookUpdates(kind: AddKind, created: Pick<Account, "label" | "icon" | "colour">, look: AddLook): { label?: string; icon?: string; colour?: string } | null {
  const out: { label?: string; icon?: string; colour?: string } = {};
  const label = look.label.trim();
  if (label && label !== created.label) out.label = label;
  if (look.icon !== created.icon && look.icon !== providerMarkName(specOf(kind).provider)) out.icon = look.icon;
  if (look.colour !== created.colour) out.colour = look.colour;
  return Object.keys(out).length > 0 ? out : null;
}

const TERMS: Partial<Record<AddKind, string[]>> = {
  codex: [
    "If you have not signed in to ChatGPT here yet, your browser opens to sign in when you add the account.",
    "OpenAI's terms apply to this use of your plan. Only the unmodified Codex program runs, and Conductor never reads its login.",
    "In a client's project this sends the client's code to your personal ChatGPT plan.",
  ],
  google: [
    "If you have not signed in to Antigravity yet, run agy in a terminal first.",
    "Google's terms apply to this use of your plan. Only the unmodified agy program runs, and Conductor never reads its login.",
    "In a client's project this sends the client's code to your personal Google plan.",
  ],
};

/** The kind's own fields, between its "Billed as" line and the name. */
function kindFormHtml(kind: AddKind): string {
  if (kind === "api_credit") {
    return `<div class="field"><label for="aam-key">API key</label><input type="password" id="aam-key" class="aikm-field" autocomplete="off" spellcheck="false" placeholder="Paste the key value"></div>`;
  }
  if (isEndpointKind(kind)) return endpointFieldsHtml(kind);
  const terms = TERMS[kind];
  return terms ? terms.map((t) => `<p class="mp-modal-hint aam-term">${escapeHtml(t)}</p>`).join("") : "";
}

function kindSelectHtml(ctx: AddContext, selected: AddKind): string {
  const kinds = kindsFor(ctx);
  const groups = [...new Set(kinds.map((k) => k.group))];
  return groups.map((g) => `<optgroup label="${g}">${kinds.filter((k) => k.group === g).map((k) => {
    const blocked = kindBlocked(k.kind, ctx);
    return `<option value="${k.kind}"${k.kind === selected ? " selected" : ""}${blocked ? " disabled" : ""}>${escapeHtml(blocked ? `${k.option} - ${blocked}` : k.option)}</option>`;
  }).join("")}</optgroup>`).join("");
}

function billedHtml(kind: AddKind): string {
  const spec = specOf(kind);
  const badge = PROVIDER_META[spec.provider].badge;
  return billedAsHtml(badge, spec.billed ?? BILLING[badge].text);
}

const primaryHtml = (kind: AddKind, busy: boolean): string =>
  busy
    ? `<i class="ph ph-spinner aem-spin"></i> ${kind === "codex" ? "Waiting for ChatGPT" : "Adding"}&hellip;`
    : kind === "subscription" ? `<i class="ph ph-sign-in"></i> Sign in` : `<i class="ph ph-plus"></i> Add account`;

/** Opens the modal. Resolves with the new account, or null when it closes without one. */
export function openAddAccountModal(ctx: AddContext): Promise<Account | null> {
  return new Promise<Account | null>((resolve) => {
    const kinds = kindsFor(ctx);
    let kind: AddKind = (kinds.find((k) => !kindBlocked(k.kind, ctx)) ?? kinds[0]!).kind;
    let look: AddLook = defaultLook(kind, ctx.accounts);
    let busy = false;

    const overlay = document.createElement("div");
    overlay.className = "aem-overlay aam-overlay";
    overlay.innerHTML = `
      <div class="aem-modal aam-modal" role="dialog" aria-modal="true" aria-label="Add account">
        <div class="aem-head">
          <span class="t">Add account</span>
          <button class="icon-btn-sq aem-close" title="Close" aria-label="Close"><i class="ph ph-x"></i></button>
        </div>
        <div class="aem-body">
          <div class="field aam-kind-field">
            <label for="aam-kind">Account kind</label>
            <cc-select id="aam-kind" aria-label="Account kind">${kindSelectHtml(ctx, kind)}</cc-select>
            <span class="mp-bill-line aam-bill"></span>
          </div>
          <div class="aam-form"></div>
          <div class="aam-sep"></div>
          <div class="aam-name-row">
            <span class="aam-avatar"></span>
            <div class="field"><label for="aam-label">Name</label><input class="fake-input" id="aam-label" type="text" autocomplete="off" spellcheck="false" placeholder="Personal, Work, a client's name"></div>
          </div>
          <div class="aam-picker"></div>
          <div class="aem-error aam-error" role="alert" hidden></div>
        </div>
        <div class="aem-actions">
          <button class="btn-secondary aam-cancel">Cancel</button>
          <button class="btn-primary aam-save"></button>
        </div>
      </div>`;

    const modal = overlay.querySelector<HTMLElement>(".aam-modal")!;
    const select = overlay.querySelector<HTMLElement & { value: string }>("#aam-kind")!;
    const form = overlay.querySelector<HTMLElement>(".aam-form")!;
    const nameEl = overlay.querySelector<HTMLInputElement>("#aam-label")!;
    const avatar = overlay.querySelector<HTMLElement>(".aam-avatar")!;
    const picker = overlay.querySelector<HTMLElement>(".aam-picker")!;
    const errEl = overlay.querySelector<HTMLElement>(".aam-error")!;
    const saveBtn = overlay.querySelector<HTMLButtonElement>(".aam-save")!;

    bindEndpointTest(form, () => (isEndpointKind(kind) ? kind : null));

    const unlock = lockInputToHost(overlay);
    const disposeBack = registerOverlayBack(() => { cancel(); return true; });

    function teardown(): void {
      wipeEndpointKey(form);
      disposeBack();
      unlock();
      document.removeEventListener("keydown", onKey);
      overlay.remove();
    }
    function close(result: Account | null): void {
      teardown();
      resolve(result);
    }
    // While an add is in flight Escape, back and Cancel are ignored: closing then
    // would report "nothing added" while the account still lands.
    const cancel = (): void => { if (!busy) close(null); };
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") { e.preventDefault(); cancel(); }
    }
    document.addEventListener("keydown", onKey);

    const filled = (): boolean => {
      if (!look.label.trim() || kindBlocked(kind, ctx)) return false;
      if (kind === "api_credit") return (form.querySelector<HTMLInputElement>("#aam-key")?.value.trim() ?? "") !== "";
      if (isEndpointKind(kind)) return endpointFieldsFilled(form, kind);
      return true;
    };
    const sync = (): void => { saveBtn.disabled = busy || !filled(); };

    function paintLook(): void {
      modal.style.setProperty("--acc", look.colour);
      avatar.innerHTML = `<span class="account-icon-badge" style="--acc:${escapeHtml(look.colour)}"><i class="ph ph-${escapeHtml(look.icon)}"></i></span>`;
    }

    function paintPicker(): void {
      renderAppearancePicker(picker, look, () => paintLook(), iconChoices(kind));
    }

    function paintKind(): void {
      overlay.querySelector<HTMLElement>(".aam-bill")!.innerHTML = billedHtml(kind);
      wipeEndpointKey(form);
      form.innerHTML = kindFormHtml(kind);
      form.hidden = form.innerHTML.trim() === "";
      saveBtn.innerHTML = primaryHtml(kind, false);
    }

    /** A new kind brings its own defaults, but keeps whatever the user already changed. */
    function switchKind(next: AddKind): void {
      const before = defaultLook(kind, ctx.accounts);
      const after = defaultLook(next, ctx.accounts);
      kind = next;
      look = {
        label: look.label === before.label ? after.label : look.label,
        icon: look.icon === before.icon ? after.icon : look.icon,
        colour: look.colour === before.colour ? after.colour : look.colour,
      };
      nameEl.value = look.label;
      errEl.hidden = true;
      paintKind();
      paintLook();
      paintPicker();
      sync();
    }

    function setBusy(on: boolean): void {
      busy = on;
      modal.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
        if (el !== saveBtn) el.disabled = on;
      });
      select.toggleAttribute("disabled", on);
      saveBtn.innerHTML = primaryHtml(kind, on);
      sync();
    }

    /** Writes the chosen name and look onto an account its kind's own command just made. */
    async function applyLook(created: Account): Promise<Account> {
      const updates = lookUpdates(kind, created, look);
      if (!updates) return created;
      try {
        return await api.updateAccount(created.id, updates);
      } catch (e) {
        console.error("[add-account-modal] update_account after add failed", e);
        showToast(`Added, but its name and picture were not saved: ${e instanceof Error ? e.message : String(e)}`);
        return created;
      }
    }

    async function add(): Promise<Account> {
      const label = look.label.trim();
      if (kind === "api_credit") {
        return applyLook(await api.addApiCreditAccount(label, form.querySelector<HTMLInputElement>("#aam-key")!.value.trim()));
      }
      if (kind === "codex") return applyLook(await api.harnessAddCodex());
      if (kind === "google") return applyLook(await api.harnessAddGoogle());
      if (isEndpointKind(kind)) return applyLook(await addEndpointFromFields(form, kind, label));
      throw new Error(`no add for ${kind}`);
    }

    async function save(): Promise<void> {
      if (busy || !filled()) return;
      if (kind === "subscription") {
        // The wizard draws its own overlay and owns the sign-in from here.
        const preset = { label: look.label.trim(), icon: look.icon, colour: look.colour };
        teardown();
        // Settles even if the wizard throws, or the page's Add button stays locked.
        let account: Account | null = null;
        try { account = await openAddAccountWizard([...ctx.accounts], preset); }
        catch (e) {
          console.error("[add-account-modal] sign-in wizard failed", e);
          showToast(`Couldn't start the sign-in: ${e instanceof Error ? e.message : String(e)}`);
        }
        resolve(account);
        return;
      }
      errEl.hidden = true;
      setBusy(true);
      try {
        const account = await add();
        busy = false;
        close(account);
      } catch (e) {
        setBusy(false);
        errEl.innerHTML = `<i class="ph ph-warning-circle"></i> ${escapeHtml(e instanceof Error ? e.message : String(e))}`;
        errEl.hidden = false;
      }
    }

    overlay.querySelector(".aem-close")!.addEventListener("click", cancel);
    overlay.querySelector(".aam-cancel")!.addEventListener("click", cancel);
    saveBtn.addEventListener("click", () => void save());
    select.addEventListener("change", () => {
      const next = select.value as AddKind;
      if (next && next !== kind) switchKind(next);
    });
    nameEl.addEventListener("input", () => { look.label = nameEl.value; sync(); });
    form.addEventListener("input", sync);
    form.addEventListener("change", sync);
    modal.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && (e.target as HTMLInputElement).type !== "color") {
        e.preventDefault();
        void save();
      }
    });

    nameEl.value = look.label;
    paintKind();
    paintLook();
    paintPicker();
    sync();
    document.body.appendChild(overlay);
    nameEl.focus();
  });
}
