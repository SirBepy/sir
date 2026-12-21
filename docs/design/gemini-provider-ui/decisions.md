# Provider marks for Google chats: agreed picture

Joe's picks (2026-12-21), drawn on the real sidebar, header, status bar, Who does what tab and slash popup with mock data (one Google chat, "Write the migration"). Phone pictures are real touch on a 390 px phone.

1. **Provider mark:** variant **C**. No corner badge anywhere. Only the model chip in the status bar swaps its robot for the Google mark (grey, primary colour on hover, Phosphor `ph-google-logo`).
2. **Reviewer row:** none. The finish check of a sub uses the existing Review row in Who does what.
3. **Slash popup:** variant **E, coloured marks**. Shared skills open in every chat with no mark. A provider's own built-in command wears that provider's coloured mark and is dimmed, unclickable and tooltipped in another provider's chat.

Joe's words that shaped it: "We don't need a corner badge or anything like that", "if a skill is only for Gemini, then we should definitely add an icon somewhere ... if I'm trying to reach it from like Claude or something, it shows it as disabled, it shows it as kind of grayed out ... a description that says this is only for Gemini models", "Why did we put a star for representing Claude? That's just silly ... maybe even we should have a colored icon".

## Agreed pictures (build to these)

- `desktop-mark-C-rest.png`, `desktop-mark-C-hover.png`, `phone-mark-C-list.jpg`, `phone-mark-C-chat.jpg`: the model chip carries the mark; the sidebar row and header title stay as they are today.
- `desktop-slash-E-colour-google.png`, `phone-slash-E-colour-google.jpg`: a Google chat. `/boost` (Google's own) wears the Google mark, normal. `/security-review` and `/ultrareview` (Claude's own) wear the Claude logo, dimmed, with "Only for Claude models" on hover (desktop only, the tooltip sits inside the hovered row).
- `desktop-slash-E-colour-claude.png`, `phone-slash-E-colour-claude.jpg`: a Claude chat, the mirror: `/security-review` normal, `/boost` and `/swarm` dimmed with "Only for Google models".
- `desktop-slash-E-grey-google.png`, `phone-slash-E-grey-claude.jpg`: the grey version, kept for the record (see Ruled out).

## Decisions

- **Mark placement:** the Google mark replaces the robot on the status bar model chip. On a phone the mark also sits before the model and effort in the header. Nothing is added to the sidebar face or the chat title.
- **Reviewer:** no new job row, no `sub_reviewer` kind. A finishing sub is checked by the Review job. This supersedes G6c's "Reviewer row" in todo pc-2012.
- **Slash popup rule:** Joe's skills (`/commit`, `/impeccable` ...) are model-agnostic and shown in every chat, unmarked. Only a provider's own built-ins (Google `/boost`, Claude `/security-review`) carry a mark. Never hide them: a built-in of another provider stays listed but dimmed, cannot be picked, and its tooltip reads "Only for Google models" or "Only for Claude models". This supersedes G8b X8 "Claude-only entries hidden" in todo pc-2012.
- **Mark colour in the slash list:** Google blue (`#4285f4`), Claude orange (`#d97757`), so a provider-only command is noticeable. This is the one deliberate exception to the grey brand-mark rule, because the mark here is the only signal on a dimmed row.
- **Claude logo:** the real Claude logo, not Phosphor's sparkle. Phosphor has no Claude glyph, so draw the CC0 simple-icons Claude logo as a CSS mask with `currentColor`, as `src/shared/service-mark.ts` does (no inline svg markup). The Google mark stays Phosphor's `ph-google-logo`.
- **Phone:** no hover, so a dimmed row shows the mark and no tooltip; tapping it does nothing.
- **Descriptions** in the pictures are drawn, not agy's wording.

## Open items for the build

- Settings' Google account badge and the status bar account chip (a person icon in Google blue today) draw Google blue where the grey rule says grey: not decided here.
- Who does what exists on desktop only; nothing to draw on a phone for it.
- UNVERIFIED: agy's live command wording and its read of `~/.gemini/skills`; the command counts researched for this job (Claude Code about 105 built-ins, agy 52 core, 14 names shared by all of Claude Code, agy, Codex and Kimi) are approximate.
- Todo pc-2012 still lists the Reviewer row (G6c) and hidden Claude-only entries (G8b X8); update both to the decisions above.

## Ruled out (pictures kept for the record)

- **Corner badge** (`desktop-mark-A-rest.png`, `phone-mark-A-*.jpg`; B drew the same badge with the account chip wearing the mark, `desktop-mark-B-rest.png`): not asked for, Joe: "we definitely don't need a corner badge". A mark after the chat title in the header is out too.
- **A "Reviewer" row** (`desktop-rev-A.png` its own group, `desktop-rev-B.png` inline after Review): Joe could not tell it from Review, and the finish check is Review's job.
- **Slash T, today** (`desktop-slash-T.png`): a Google chat shows Claude's built-ins as if agy could run them.
- **Slash A, agy's commands only** (`desktop-slash-A.png`) and **B, same plus a header strip** (`desktop-slash-B.png`): hide what exists elsewhere and break "his skills work in every chat".
- **Slash C, Claude-only entries dimmed with a "Claude only" tag** (`desktop-slash-C.png`, `phone-slash-C.jpg`) and **D, grey marks with the tooltip beside the wrong row** (`desktop-slash-D-google.png`): the tag drew a word where the mark says it, and D's tooltip looked like it belonged to the row above.
- **Grey marks in the slash list** (`desktop-slash-E-grey-google.png`): follows the brand rule, but is hard to spot on a dimmed row; Joe picked coloured.
- **No marks, hover text only:** offered on the last card, not picked.
- **Dimming Claude's roughly 87 user skills in a Google chat:** wrong model, skills are model-agnostic and open everywhere.
