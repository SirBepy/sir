# Settings redesign: the agreed pictures

Joe approved this redesign on 2026-12-25 (todo pc-2044). The options were drawn in the shared mockup
`redesign-talks-settings-and-home` (region `settings`), and the decision record is the preview
`settings-redesign-decisions`. Those previews can vanish from the store, so this folder holds the
agreed design as files. Each build round compares what it built against these PNGs, one state at a time.

## What Joe picked

| Question | Pick |
|---|---|
| Settings layout | **A, sidebar.** The 560 px popup (`src/shared/settings-popup.ts`) becomes a full-screen page in the Chats window. Search and the section list sit on the left and the open page on the right. Esc or the X goes back to the chat. The add-account flow and confirm dialogs stay modal. The role sheet becomes a side panel inside the page. |
| Accounts | **B, one flat list.** Each row leads with the account's own avatar, and the line under the name says which company it is. There is one Add account button. Dropped: the company sections, the billing legend, the empty dashed add rows, the token expiry lines and the Terminal row. A warning appears only when a sign-in is about to break. |
| Add account | **One modal whose first field is an Account kind dropdown.** Below it comes that kind's own form. Joe added mid-talk that **every kind sets a name, an icon and a colour when it is added**, using the edit-account modal's pickers. |
| Models and effort | **A, one table.** It is its own page with a row per chat and job (`src/shared/routing-kinds.ts`). Account, model and effort are changed in the row. The Every job strip sits on top. A Personal or Client dropdown replaces the payment-group tabs. Fallback and range open from the row's caret. Chat defaults loses its default model and effort, because the New chat row is that setting now. The offered-models list moves into a fold on this page. |
| Phone | The section list comes first, then the page with a back arrow, and the bottom bar stays. Accounts lists only what the phone lists today (Claude kinds). In the models table each row wraps to two lines. |

## Picture to state

| Picture | State | Source |
|---|---|---|
| `desktop-accounts.png` | Desktop full-screen page with the sidebar, on the Accounts page (flat list, one row with the sign-in warning) | `desktop-accounts.html` |
| `add-account-claude.png` | Add account modal: Account kind first (Claude plan), its "Billed as" line, then name, icon and colour | `add-account.html` `#state`, over `desktop-accounts.html` |
| `add-account-kinds.png` | The same modal with the Account kind dropdown open: Claude kinds, then other companies | `add-account.html` `#state` |
| `add-account-chatgpt.png` | Add account with ChatGPT chosen: the form follows the kind, and the provider mark is offered first as the icon | `add-account.html` `#state-chatgpt` |
| `desktop-models.png` | Models and effort page: For dropdown, Every job strip, one table of all 13 rows, a fallback chip on Review, and the offered-models fold | `desktop-models.html` |
| `phone-list.png` | Phone: the section list, where Accounts and Models & effort replace "Accounts & models" | `phone.html` `#list` |
| `phone-accounts.png` | Phone: the Accounts page (Claude kinds only) | `phone.html` `#accounts` |
| `phone-models.png` | Phone: the Models and effort page, each row on two lines | `phone.html` `#models` |

## How the pictures are made

`shoot.design.ts` boots the real app in the view harness against a mocked backend and opens today's
Settings > Accounts page. That loads every Settings stylesheet, the Void theme, the fonts and the Phosphor
icons. The script then mounts each HTML file's `<template>` on top. The markup uses the app's own
components: `view-header`, `acc-row`, `account-icon-badge`, `acc-default-badge`, `acc-drift-warning`, the
edit-account modal shell (`aem-modal`), `appearance-picker`, the Every job strip (`mp-bulk`), `mp-ab`,
`mp-rb`, `mp-pips`, `mp-then`, `mp-bill-line`, `cc-select` and `kit-nav-row`. `settings-redesign.css`
holds only the pieces the app does not have yet (`srd-*`: the sidebar, the page frame, the row usage
meters, the table and the fold), all built from the app's tokens. The phone pictures go through
`mountViewPhone`, so the header, back arrow, bottom bar and section list are the real phone path.

Re-render from the repo root:

```
$env:VIEW_HARNESS_PORT=4487; pnpm exec playwright test --config docs/design/settings-redesign/playwright.design.config.ts
```

## Notes for the build

- The row usage meters (5h and week, or "used" for API credit) come from the agreed mockup's flat list.
- The app's dropdown (`.ccs-trigger`) has a 150 px floor. The phone table lowers it so two dropdowns fit on one row.
- The role sheet as a side panel is described in the decision record but is not drawn here.
