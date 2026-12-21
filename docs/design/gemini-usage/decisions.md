# Gemini limits next to Claude's (D7)

Agreed picture for round G7. Joe's pick (2026-12-21): **B, grouped by provider**, with the rule that **every subscription is its own dial and its own card** inside its provider's group, so two Claude subscriptions, two Gemini subscriptions and one ChatGPT subscription each stay individually visible. Joe's words: "it should be grouped by subscription, obviously. Maybe I will have two Claude subscriptions and two Gemini subscriptions and one ChatGPT subscription or something. And at that point we should be able to see each individual subscription."

## How the pictures were made

Drawn by the real tray overlay (`src/views/overlay/overlay.ts`), the real dashboard account cards (`src/views/dashboard/account-selector.ts`) and the real phone header dials (`src/views/sessions/usage-dials.ts`, through `mountViewPhone` with real taps), on Joe's real accounts (personal, Google) and the figures read on 2026-12-21:

- Claude plan: no 5h limit (one weekly ring), 15 % used, resets Dec 26 12:00 Warsaw. Read by the Claude CLI's `get_usage` control request (U0, D3100).
- `agy usage --json`, agy 1.6.1: Gemini models, weekly 78.6 % left and 5h 95.5 % left, with reset times; Claude and GPT models inside Antigravity, 100 % left on both windows, no reset time.

A scratch script only regrouped the real cells under the provider names and moved a second group's real rings into the Gemini card. The Google account is a harness account in the app and the dials draw plan accounts only, so the pictures feed it as a plan account.

## Agreed pictures (B)

| File | Shows |
|---|---|
| `tray-B-1-rest.png` | Tray at rest: Claude group, hairline, Gemini group, a small grey provider name under each |
| `tray-B-2-hover.png` | Tray hover on the Gemini dial: name, used/safe-pace percents, reset countdown above |
| `dash-B-1-cards.png` | Dashboard cards under a Claude and a Gemini heading; the Gemini card holds both groups agy reports |
| `phone-B-1-rest.jpg` | Phone header at rest: dials split by a hairline, no names (no room) |
| `phone-B-2-tap.jpg` | Tap on the Gemini dial: the real card with both groups |
| `tray-B2-1-rest.png`, `tray-B2-2-hover.png`, `dash-B2-1-cards.png`, `phone-B2-1-rest.jpg`, `phone-B2-2-tap.jpg` | Joe's case: two Claude and two Gemini subscriptions. The second Claude ("work") and second Gemini ("Google 2") are illustrative accounts with invented figures, only to show the layout |

## Rules for G7

1. One dial and one card per subscription account, in registry order, inside its provider's group. A provider with no account has no group. The groups are ordered by the first account of each provider.
2. A provider group in the tray is a hairline between groups and a small grey provider name under the group. The mark from D8 replaces the name when D8 lands; the name stays as the label until then.
3. Dashboard: one heading per provider, its cards under it. The phone's header keeps only the hairline; the provider name is on the tapped card.
4. agy reports what is left; the app draws what is used (79 % left reads 21 %), like Claude.
5. A Gemini card holds one pair of rings (5h, 7d) per group agy reports, each under a small group name (Gemini models, Claude and GPT models). The tray dial and the hover show the Gemini models group only.
6. Settings > Accounts gets one quiet line under the Google account like the Kimi row, e.g. "5h 5% · resets in 4h 27m · week 21%".
7. A plan with no 5h limit draws one ring, as today.
8. Codex and ChatGPT later are one more group with the same rules.

## Limits found while drawing (G7 must handle)

- A group with no reset time (agy gives none for an unused group) is drawn by today's code as `--` for the 5h ring and `0%/99%` for the week, because the card assumes the window ends within the hour. It reads as unfinished in the second group of the Gemini card. G7 should draw an unstarted window as 0 % with no safe-pace figure.
- The dial's hover circle truncates a long name ("Gemini mo...", seen in variant C). Account names in the tray should stay short.
- The tray overlay grows by one dial per subscription; a long row is wide.
- Harness accounts are not plan accounts to `buildOverlayRows` and `isPlanAccount`; G7 maps them in. Not decided here: where the Claude and GPT group's percents show on the tray dial (not shown in these pictures).

## Ruled out

- **A, one more dial** (`*-A-*`): the Claude and GPT group is not drawn anywhere, and nothing groups several subscriptions per provider.
- **C, every limit its own dial** (`*-C-*`): the tray grows by two dials per Google account, two Gemini dials look alike until hovered, and an account stops being one thing you can point at.
- Provider marks in the pictures: D8 decides them, so B's grey names are placeholders.
