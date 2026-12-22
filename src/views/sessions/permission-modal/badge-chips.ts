// Option badge markup shared by the option rows (question-ui-templates.ts) and the
// preview stage (option-previews.ts). Split out so the stage can wear the same
// chips without importing the templates, which import the stage.

import { escapeHtml } from "../../../shared/escape-html";
import { BADGE_META } from "./types";
import type { OptionBadge, QuestionOption } from "./types";

/** An option's badges that this build knows, in the asker's order. A card stored
 *  before badges existed has none; a token a newer asker invented is dropped
 *  rather than drawn as a chip with no colour. */
export function knownBadges(opt: Pick<QuestionOption, "badges"> | undefined): OptionBadge[] {
  const seen = new Set<OptionBadge>();
  for (const b of opt?.badges ?? []) if (Object.hasOwn(BADGE_META, b)) seen.add(b);
  return [...seen];
}

/** True when any of these options carries a badge: the stage then reserves its
 *  badge slots for every option, so stepping between options never moves the card. */
export function anyBadges(opts: Pick<QuestionOption, "badges">[]): boolean {
  return opts.some((o) => knownBadges(o).length > 0);
}

export function badgesHtml(badges?: OptionBadge[]): string {
  const known = knownBadges({ badges });
  if (!known.length) return "";
  const chips = known.map((b) => {
    const m = BADGE_META[b];
    return `<span class="prompt-badge prompt-badge--${m.cls}"><i class="${m.icon}"></i>${m.label}</span>`;
  }).join("");
  return `<span class="prompt-badges">${chips}</span>`;
}

/** The compact mark on a filmstrip thumbnail: one icon-only dot per badge, in the
 *  badge's own colour and icon, named by title and aria-label because there is no
 *  room for its words. Empty for an option without badges. */
export function thumbMarksHtml(badges?: OptionBadge[]): string {
  const known = knownBadges({ badges });
  if (!known.length) return "";
  const dots = known.map((b) => {
    const m = BADGE_META[b];
    return `<span class="prompt-mark prompt-mark--${m.cls}" role="img" title="${escapeHtml(m.label)}" aria-label="${escapeHtml(m.label)}"><i class="${m.icon}" aria-hidden="true"></i></span>`;
  }).join("");
  return `<span class="prompt-stage__marks">${dots}</span>`;
}

/** The badge names for a thumbnail's own accessible name ("Preview One, Recommended"). */
export function badgeNames(badges?: OptionBadge[]): string {
  return knownBadges({ badges }).map((b) => BADGE_META[b].label).join(", ");
}
