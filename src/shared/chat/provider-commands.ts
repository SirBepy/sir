// The slash commands a Google chat's agent (agy) announces with `available_commands_update`. The driver cuts
// each announcement (chat_core/drivers/acp/decode.rs `cut_commands`) and it reaches the page as a
// `notification{kind:"available_commands"}`; the event store hands it here instead of drawing it, and the chat's slash popup reads it
// back per session. In memory only, and announced once when the agy process starts: a page reload while the
// process keeps running shows no agy commands until the chat's process starts again. A session that leaves the
// live registry is dropped (event-store-eviction.ts `evictEnded`).

import type { SlashEntry } from "../../types/ipc.generated";
import { getCachedAccount } from "../accounts-cache";
import { isCodexAccount, isHarnessAccount } from "../account-chip";

/** The runtimes whose own commands the popup tells apart. Codex announces none (it has `skills/list`, no
 * `available_commands` feed), so a ChatGPT chat has no provider commands of its own: only the other
 * providers' built-ins show, dimmed. */
export type SlashProviderId = "claude" | "google" | "codex";

const bySession = new Map<string, SlashEntry[]>();
const listeners = new Set<(sessionId: string) => void>();

/** The provider a chat runs on, from its account: a ChatGPT (Codex) account is Codex, any other harness account is Google, every other one is Claude. */
export function slashProviderOfAccount(accountId: string | null | undefined): SlashProviderId {
  const account = getCachedAccount(accountId ?? null);
  return isCodexAccount(account) ? "codex" : isHarnessAccount(account) ? "google" : "claude";
}

/** The notification's body (a JSON list of `{name, description, args}`) as popup entries, each marked Google's own. */
export function parseProviderCommands(body: string): SlashEntry[] {
  let list: unknown;
  try {
    list = JSON.parse(body);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: SlashEntry[] = [];
  for (const raw of list) {
    const c = raw as { name?: unknown; description?: unknown; args?: unknown } | null;
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (!name) continue;
    out.push({
      name,
      args: typeof c?.args === "string" && c.args ? c.args : null,
      description: typeof c?.description === "string" ? c.description : "",
      source: { kind: "builtin" },
      path: null,
      menu_hidden: false,
      scope_key: null,
      off_here: false,
      provider: "google",
    });
  }
  return out;
}

/** Keeps the newest announcement of a session: agy sends the whole list each time. */
export function setProviderCommands(sessionId: string, entries: SlashEntry[]): void {
  bySession.set(sessionId, entries);
  listeners.forEach((fn) => fn(sessionId));
}

export function providerCommands(sessionId: string | null | undefined): readonly SlashEntry[] {
  return (sessionId && bySession.get(sessionId)) || [];
}

/** Every Google chat's commands, one entry per name: what a Claude or ChatGPT chat lists (dimmed) for the other provider. */
export function allProviderCommands(): readonly SlashEntry[] {
  const seen = new Map<string, SlashEntry>();
  for (const list of bySession.values()) for (const e of list) if (!seen.has(e.name)) seen.set(e.name, e);
  return [...seen.values()];
}

/** Called after every announcement, so an open popup can re-read. Returns the unsubscribe. */
export function onProviderCommands(fn: (sessionId: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A chat that was put away or closed forgets its list. */
export function clearProviderCommands(sessionId: string): void {
  bySession.delete(sessionId);
}
