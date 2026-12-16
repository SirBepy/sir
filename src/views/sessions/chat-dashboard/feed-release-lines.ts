// What a shipped-release Feed card shows when it is opened: that version's What's new lines (src/changelog/entries.ts), as the
// markdown the card's body draws. A version with no entry returns null and the card keeps the sub's own words.

import { ENTRIES, type ChangelogDetail } from "../../../changelog/entries";

const detailText = (d: ChangelogDetail): string => (typeof d === "string" ? d : d.text);

/** The version's items as a markdown list: each card's title and caption, then its change lines nested under it. */
export function releaseLinesMd(version: string): string | null {
  const entry = ENTRIES.find((e) => e.version === version);
  if (!entry || entry.items.length === 0) return null;
  return entry.items
    .map((it) => [`- **${it.title}**: ${it.caption}`, ...(it.details ?? []).map((d) => `  - ${detailText(d)}`)].join("\n"))
    .join("\n");
}
