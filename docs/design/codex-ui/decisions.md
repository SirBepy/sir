# Codex UI (DC3): agreed design

Design round DC3 of `docs/design/acp-core/plan.md`. Codex (ChatGPT plan, `codex app-server`) shows up in the app exactly the way Gemini already does. Nothing here is a new look: it is G8's provider UI (`docs/design/gemini-provider-ui/decisions.md`), the grouped usage of `docs/design/gemini-usage/decisions.md` and the Settings account section as it exists today, with a second provider dropped in. No UI is built in this round, and Settings is not redesigned (Joe, 2026-12-23: he redesigns it as a full screen later).

No new choice needs Joe's card: every surface reuses a picked pattern, and the two small calls below (name, colour) are Claude's, low stakes and overrulable.

## How the pictures were made

Drawn from the real components, never from an imitation. `codex-design.view.spec.ts.txt` (the scratch view-harness spec, kept as a method record, not run in CI) mounts the real views (`mountView` desktop 1280, `mountViewPhone` 390 px real touch) with a ChatGPT-shaped harness account:

- id `acc-codex`, label "ChatGPT", colour `#10a37f`, models `gpt-codex` "GPT Codex" (efforts low, medium, high, xhigh) and `gpt-mini` "GPT Mini" (minimal, low, medium, high), tier "Plus". All illustrative and UNVERIFIED: Codex is not installed on this PC and `model/list` / `account/rateLimits/read` were never called.
- Everything the picture shows is the product's own rendering of that account (account row, picker, model chip, effort ladder, tray and dashboard usage, slash popup, phone header and usage sheet).
- Only these things are swapped by script, because the product cannot draw them yet: the Google mark glyph becomes Phosphor's `ph-open-ai-logo` (checked to render), the words "Google/Gemini" become "ChatGPT" in the few places the code hardcodes them, the dashboard card is moved into its own "ChatGPT" provider section (the code groups by account kind today), and the dashboard's "GEMINI MODELS" group name is removed (see Usage). Each is a thing the build must make real (rules for C3 below).
- The pictures that differ most from Gemini's: the add card, the dashboard and the effort ladder.

## Agreed design per surface

### Provider mark
Phosphor `ph-open-ai-logo`, same treatment as G8's Google mark: grey, tinted on hover, only the status-bar model chip swaps its robot for it (`desktop-chip-rest.png`, `desktop-chip-hover.png`). No corner badge, nothing on the sidebar face or the chat title. On a phone it also sits before the model and effort in the header (`phone-chat-header.png`). Colour in the slash list follows G8's one exception (coloured marks), see Chat.

### Accounts (Settings > Accounts, desktop only)
- Today's dashed "ChatGPT / Codex: coming later" row (`desktop-settings-0-today.png`) becomes, with no account yet, an "Add ChatGPT account" row in the same dashed style (`desktop-settings-1-add-row.png`): "Sign in with your ChatGPT plan, no API key".
- With an account: a normal `acc-row` under a ChatGPT section header, status line "Experimental, signs in through Codex" plus the tier when known ("Plus"), billing chip "Subscription", kebab with Remove only, like the Google account (`desktop-settings-2-row.png`). One ChatGPT account at most, like Google, until a reason appears.
- Add flow: the existing key-modal shell (`add-google-modal.ts`) with the same four paragraphs and the "experimental" tag (`desktop-settings-3-add-card.png`). Wording: it runs OpenAI's own Codex program under the user's own sign-in, never reads its login, and warns once that a client's code goes to the personal plan in a client project (pc-2012 Decided 8). The sign-in itself happens in a terminal (`codex login`), not in our UI.
- Phone: no accounts section, same as Gemini.

### Model picker and chat chips
The account picker lists ChatGPT under "Other providers" next to Google (`desktop-account-picker.png`). The model popup is the harness popup unchanged: model row from `model/list`, effort ladder from each model's `supportedReasoningEfforts` (`desktop-model-picker.png`, shows low, medium, high, xhigh for `gpt-codex`; a model with a different ladder shows its own, as `effortsForAccount` already does for harness accounts). The effort labels are Codex's own words, not Claude's.

### Usage (grouped, per `docs/design/gemini-usage/decisions.md`)
- One dial pair per window: a 5 h and a weekly window from `account/rateLimits/read` (primary and secondary), same dials as Claude and Gemini. UNVERIFIED until round C1 reads the real response; if Codex reports only one window the second dial is simply absent.
- Tray: a ChatGPT overlay row with the provider mark, `32%/58%` style lines and the same hover card as Gemini (`desktop-usage-tray-rest.png`, `desktop-usage-tray-hover.png`).
- Dashboard: **one section per provider**, so a ChatGPT card sits under its own "ChatGPT" heading beside Claude and Gemini (`desktop-usage-dashboard.png`). A provider with a single group shows no group name inside its card (Gemini's "GEMINI MODELS" group label exists only because its limits come as model groups; Codex has one group, so the label would repeat the heading).
- Phone: the usage dial and its detail sheet get the same ChatGPT card (`phone-usage-rest.png`, `phone-usage-tap.png`).
- Colour: the card border and dials take the account colour `#10a37f` (OpenAI green). See Claude's calls.

### Chat and slash popup
G8's slash rule applies unchanged: Joe's skills (`/commit`) and shared commands open in every chat unmarked, a provider's own built-ins wear that provider's coloured mark, and a built-in of another provider is listed dimmed with "Only for Claude models" (`desktop-slash-codex.png`, `phone-slash-codex.png`: Claude's `/security-review` and `/ultrareview` dimmed in a Codex chat). Codex has no `available_commands` feed (it has `skills/list`), so a Codex chat has no Codex-own entries and no OpenAI-coloured marks until a real source exists. Nothing is invented. The shared `/compact` row in the picture is drawn from the scratch data, not a claim that Codex ships it.

## Claude's calls (overrule any)

1. **Account name "ChatGPT"** (plan name), not "Codex" or "OpenAI". A user knows the product they pay for; "Codex" stays in the add card's wording.
2. **Colour `#10a37f`.** The brand mark stays grey per the brand rule, but account and provider colours are already coloured elsewhere (Google blue, Claude orange). Three tints were drawn (`desktop-colour-A-*` `#10a37f`, `-B-*` `#74aa9c`, `-C-*` `#b8bdd0`); on the cards the three read alike, the tray shows the difference. Claude picked A.
3. **No ChatGPT-own slash entries** until Codex gives a real source (above).

## Rules for the build (C3)

- `HarnessProvider` (`src/types/ipc.generated.ts`) holds only `"antigravity"` today and `providerIdOf` maps every harness account to `google`: add a `codex` provider value and have `providerIdOf` read it, or ChatGPT is drawn Google.
- `PROVIDER_META` gets a `codex` row (icon `ph-open-ai-logo`, colour, "Subscription" badge); `serviceMarkHtml`'s Phosphor map gets the logo, so the slash popup and chip use one helper.
- Dashboard grouping moves from account kind to provider (`google-usage.ts`, `account-selector.ts`, tray `buildOverlayGoogleRow(s)`); `geminiGroup` requires a group name starting "Gemini", so a Codex group needs its own picker.
- `accounts` Settings: replace `codexRowHtml`/`codexSectionHtml` with the add row and a real section; `statusLine` in `account-rows.ts` says "Signed in through agy" for every harness today and needs the provider word.
- Add the view specs the pictures imply (one per surface, each with a `// asserts:` header); `docs/design/acp-core/plan.md` C3 lists them.

## Open and UNVERIFIED

- Codex wire facts (`model/list`, `supportedReasoningEfforts`, the rate-limit windows, `skills/list`) come from the plan and docs, never from a live Codex.
- Model names and the tier in the pictures are illustrative.
- The OpenAI logo uses Phosphor's `ph-open-ai-logo`: confirmed to render, brand-rule fit not checked beyond that.
- Settings' own redesign is Joe's later round; this design reuses today's section layout and must survive that move.

## Ruled out

- A new look for Codex: Joe's whole intent is one provider look.
- Corner badge, account-chip mark, a mark after the chat title: inherited G8 rulings.
- Hiding Claude's built-ins in a Codex chat (G8: shown dimmed, never hidden).
- Inventing Codex slash commands, or showing `/model`-style Codex commands with no source.
- Colour B `#74aa9c` and C `#b8bdd0`: reads washed out beside Claude's orange and Gemini's blue.
- Keeping "GEMINI MODELS" as a group label inside the ChatGPT card (a lie for a different provider).
- Redesigning Settings here (Joe's later full-screen round).
