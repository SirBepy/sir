// The one table that says how each kind of account looks and what a preset
// prefills: icon, colour and billing label per provider. Settings > Accounts &
// models reads it for the account rows, the role cards and the Add account
// modals; nothing else keeps its own copy of a provider's icon or colour.
// Every account keeps the icon and colour its owner picked when it was added
// (stored on the account); this table is the look of one with no such choice.

import type { EndpointAuth, EndpointPreset } from "../types/ipc.generated";

export type ProviderId = "claude" | "api_credit" | "google" | "codex" | EndpointPreset;
/** The three ways a chat is billed. A flat fee with limits set by the provider is one label whether it is a Claude plan or Kimi Code. */
export type AccountBadge = "Subscription" | "Included credit" | "Pay per token";

export interface BillingMeta {
  label: AccountBadge;
  colour: string;
  /** One sentence for the legend and the "Billed as" line. */
  text: string;
}

export const BILLING: Readonly<Record<AccountBadge, BillingMeta>> = {
  "Subscription": { label: "Subscription", colour: "#e0a64e", text: "A flat monthly fee. The provider sets the limits (Claude: a 5-hour and a weekly window)." },
  "Included credit": { label: "Included credit", colour: "#10b981", text: "Your Max plan includes some API credit each month. Chats use it up, then stop." },
  "Pay per token": { label: "Pay per token", colour: "#9a7dfc", text: "You are charged for each request, with no cap of its own. DeepSeek and OpenRouter show what is left." },
};

/** The coloured chip of one billing label. Styled by `.mp-badge` in shared/billing-chip.css, which no page scope gates, so a modal on the host draws it too. */
export function billChipHtml(badge: AccountBadge): string {
  return `<span class="mp-badge" style="--acc:${BILLING[badge].colour}">${BILLING[badge].label}</span>`;
}

/** The "Billed as <chip> <sentence>" line of an add form or a kind card; `text` is the label's own sentence unless a kind says it more exactly. */
export function billedAsHtml(badge: AccountBadge, text: string = BILLING[badge].text): string {
  return `<i class="ph ph-receipt"></i><span>Billed as ${billChipHtml(badge)} ${text}</span>`;
}

export interface ProviderMeta {
  id: ProviderId;
  /** The name the Add account modal's provider select and a new account's label start from. */
  label: string;
  /** Phosphor classes, weight included (`ph-fill ph-moon-stars`). */
  icon: string;
  colour: string;
  badge: AccountBadge;
}

export const PROVIDER_META: Readonly<Record<ProviderId, ProviderMeta>> = {
  claude: { id: "claude", label: "Claude subscription", icon: "ph-fill ph-sparkle", colour: "#d97757", badge: "Subscription" },
  api_credit: { id: "api_credit", label: "API credit", icon: "ph ph-key", colour: "#10b981", badge: "Included credit" },
  google: { id: "google", label: "Google", icon: "ph ph-google-logo", colour: "#4285f4", badge: "Subscription" },
  // OpenAI green (docs/design/codex-ui/decisions.md, Claude's call 2).
  codex: { id: "codex", label: "ChatGPT", icon: "ph ph-open-ai-logo", colour: "#10a37f", badge: "Subscription" },
  kimi_code: { id: "kimi_code", label: "Kimi Code", icon: "ph-fill ph-moon-stars", colour: "#4ea1ff", badge: "Subscription" },
  deepseek: { id: "deepseek", label: "DeepSeek", icon: "ph-fill ph-fish", colour: "#6f86ff", badge: "Pay per token" },
  openrouter: { id: "openrouter", label: "OpenRouter", icon: "ph-fill ph-shuffle", colour: "#9a7dfc", badge: "Pay per token" },
  custom: { id: "custom", label: "Custom endpoint", icon: "ph ph-plugs-connected", colour: "#8a8fa3", badge: "Pay per token" },
};

export interface EndpointPresetSpec {
  baseUrl: string;
  authStyle: EndpointAuth;
  /** Model ids the model picker offers; empty = the provider serves any id. */
  models: readonly string[];
}

/** From the vendors' docs, UNVERIFIED until a real key is tried (docs/architecture/providers.md). */
export const ENDPOINT_PRESETS: Readonly<Record<Exclude<EndpointPreset, "custom">, EndpointPresetSpec>> = {
  kimi_code: { baseUrl: "https://api.kimi.ai/coding/", authStyle: "bearer", models: ["k3.1-pro", "kimi-for-coding"] },
  deepseek: { baseUrl: "https://api.deepseek.com/anthropic", authStyle: "bearer", models: ["deepseek-v4-pro", "deepseek-flash"] },
  openrouter: { baseUrl: "https://openrouter.ai/api", authStyle: "bearer", models: [] },
};

/** The provider an account belongs to. A missing `kind` is a subscription (older daemons and peers). */
export function providerIdOf(a: { kind?: string; endpoint?: { preset?: EndpointPreset } | null; harness?: { provider?: string } | null }): ProviderId {
  if (a.kind === "api_credit") return "api_credit";
  if (a.kind === "endpoint") return a.endpoint?.preset ?? "custom";
  if (a.kind === "harness") return a.harness?.provider === "codex" ? "codex" : "google";
  return "claude";
}

export interface AccountLook {
  icon: string;
  colour: string;
  badge: AccountBadge;
}

/** What the daemon stamps on a new account of these kinds before anyone picks
 * (`accounts/endpoint.rs`, `accounts/api_credit.rs`). It reads as "not chosen",
 * so an account added before the picker existed keeps its provider's look. */
const STAMPED_LOOK: Readonly<Record<string, { icon: string; colour: string }>> = {
  endpoint: { icon: "plug", colour: "#0ea5e9" },
  api_credit: { icon: "key", colour: "#d97706" },
};

/** The bare Phosphor name of a provider's mark (`ph-fill ph-moon-stars` -> `moon-stars`), the form an account stores. */
export function providerMarkName(id: ProviderId): string {
  return PROVIDER_META[id].icon.split(" ").find((c) => c.startsWith("ph-") && c !== "ph-fill")!.slice(3);
}

type LookInput = { kind?: string; icon?: string; colour?: string; endpoint?: { preset?: EndpointPreset } | null; harness?: { provider?: string } | null };

/** The icon (bare Phosphor name) and colour an account wears, in the form it stores:
 * what its owner picked, else its provider's (a Claude plan with nothing stored wears
 * the plain user icon). An empty field is an account stored before it had one, so it
 * gets the default and keeps everything else. The pickers start from this. */
export function chosenLook(a: LookInput): { icon: string; colour: string } {
  const id = providerIdOf(a);
  const stamped = STAMPED_LOOK[a.kind ?? ""];
  return {
    icon: a.icon && a.icon !== stamped?.icon ? a.icon : id === "claude" ? "user" : providerMarkName(id),
    colour: a.colour && a.colour !== stamped?.colour ? a.colour : PROVIDER_META[id].colour,
  };
}

/** How one account draws. A provider's own mark keeps its table weight (`ph-fill`). */
export function accountLook(a: LookInput): AccountLook {
  const id = providerIdOf(a);
  const meta = PROVIDER_META[id];
  const { icon, colour } = chosenLook(a);
  return { icon: icon === providerMarkName(id) ? meta.icon : `ph ph-${icon}`, colour, badge: meta.badge };
}
