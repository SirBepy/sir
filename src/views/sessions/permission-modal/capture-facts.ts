import { escapeHtml } from "../../../shared/escape-html";

export const CAPTURE_TOOL = "mcp__cc_conductor__capture_secret_from_page";

/** A permission card no auto path may answer, same as a question or a secret.
 *  A guarded `schedule` add stores a shell command the daemon runs on every
 *  firing with no chat or card around it, and a `project_mcp` add lists a program
 *  the daemon starts on every later turn, so the human must see that exact
 *  command: neither auto-accept nor a remembered Always-allow rule applies.
 *  Lives here, pure, so the shared Feed model can ask it without pulling in gating.ts's state. */
export function needsHumanApproval(payload: { tool_name: string; input?: unknown }): boolean {
  const input = payload.input as { guard?: unknown; action?: unknown } | null | undefined;
  if (payload.tool_name === "mcp__cc_conductor__project_mcp") return input?.action === "add";
  // Reading a credential off a page into a file: a page the chat read must never be able to
  // steer the save, so only a person's own click on the card answers it.
  if (payload.tool_name === CAPTURE_TOOL) return true;
  if (payload.tool_name !== "mcp__cc_conductor__schedule") return false;
  const guard = input?.guard;
  return typeof guard === "string" && guard.trim() !== "";
}

const ROWS: Array<[string, string]> = [
  ["Save", "label"],
  ["Page", "page"],
  ["Element", "found"],
  ["Length", "length"],
  ["Into file", "file"],
  ["As key", "key"],
];

/**
 * The facts Joe approves a page-to-file secret save on, drawn open on the card instead of
 * inside the collapsed "Tool input" dump: a hostile page can offer look-alike elements, so
 * the page, the element's tag and id and its text length must be seen without a click.
 * The daemon builds these fields from a read of the element that never carries its text, so
 * nothing here is the secret; every value is escaped because the page worded some of them.
 */
export function captureFactsHtml(input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>;
  const rows = ROWS.filter(([, key]) => o[key] !== undefined && o[key] !== null && o[key] !== "")
    .map(([name, key]) => {
      const raw = String(o[key]);
      const text = key === "length" ? `${raw} characters` : raw;
      return `<div class="prompt-card__fact"><dt>${escapeHtml(name)}</dt><dd><code>${escapeHtml(text)}</code></dd></div>`;
    })
    .join("");
  if (!rows) return "";
  const note = o.temporary ? `<p class="prompt-card__fact-note">Temporary: removed again when this chat ends.</p>` : "";
  return `<dl class="prompt-card__facts">${rows}</dl>${note}`;
}
