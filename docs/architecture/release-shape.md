# Release shape and CI-owned version

Read before touching `.github/workflows/`, `tauri.conf.json`'s version, or recovering from a failed release.

`src-tauri/tauri.conf.json`'s committed `version` is intentionally stale locally, CI-owned: the "Sync version" step in `.github/workflows/desktop-build.yml` jq-rewrites it (and Cargo.toml, package.json) to the real version before every release build, and also sets the CI copy's `beforeBuildCommand` to `npm run build --ignore-scripts` so the release skips the npm `prebuild` hook (a ~10 min debug cargo compile that only writes `ipc.generated.ts`, which the bundle does not read).

**Release shape: Windows publishes first.** `tauri-release.yml` builds Windows and macOS as separate calls of `desktop-build.yml`. `tag` and `publish-windows` wait on the Windows build and the two check jobs only (`test`: cargo test plus Typecheck, which needs the ts-rs types cargo writes; `test-frontend`: check:css-vars plus vitest, no cargo; they run in parallel with each other and with the builds, and `tag` needs both, so every check still gates the release; `tests/release-workflow-shape.test.mjs` locks that shape); `publish-macos` adds the macOS assets and its `latest.json` entry afterwards, and `upload-android` attaches the APK. Until `publish-macos` lands, `latest.json` has no `darwin-aarch64` entry and a Mac client's update check ERRORS (tauri-plugin-updater `TargetsNotFound`), it does not report "no update". If macOS fails after Windows shipped, rerun with `gh run rerun <run-id> --failed` within 30 days of the run (GitHub's rerun limit; the artifacts last 90 days but an older run cannot be rerun; the rerun semantics for reusable-workflow jobs are unconfirmed until the first real red macOS run, so check what it reran), never a full rerun or a same-version push: `check` skips once the tag exists, so everything is skipped and macOS never publishes. A code fix for macOS needs a version bump, and until one ships every Mac client keeps getting that update-check error (an "On startup" Mac user only rechecks on launch or Retry). `auto-fix-release.yml` only acts on failures before the tag exists (`check`, `build-windows`, `tag`) for the same reason. `publish-macos` and `upload-android` add assets to an already-published release, so GitHub's "immutable releases" setting must stay off (it is off now).

## What's new (the visual changelog on the empty session screen)

Read before editing `src/changelog/`, `src/views/sessions/whats-new/`, the "Updated to vX" toast (`src/shared/update-toast.ts`), or when writing a release's entry. Each release that changes something Joe can see gets a hand-written entry, committed BEFORE the `VERSION:` bump commit; a release with no entry is simply not announced.

### What Joe sees

The pane that says "Select or create a session" also carries a **What's new** button. Pressed, it opens an inline panel under the line: the heading, one quiet control beside it that shows the shown release's version and the day it came out ("v0.2.171 · Dec 14"; a quiet `<cc-select>` (`src/shared/cc-select/`, the app's own dropdown: a popover on a desktop, the bottom sheet on a phone), so clicking it lists every release newest first and picking one shows that release), and that release's changes in two sections that its own data decides: the cards that have a picture are preview tiles on top in three columns (two, then one, as the card area narrows, by container query), and the cards without one are a quiet list of compact rows below (icon, title, one line, "N changes"), never a placeholder tile. The labels "You can see these" and "Also in this version" show only when both sections exist, a section with nothing in it is not drawn, and each section keeps the entry's order (`splitByPicture` in `whats-new.ts`; the agreed pictures are in `docs/design/whats-new-sections/`). There are no version chips, no side list and no close button. A card is a theme: a real screenshot (a card with none is a row in the list below, see above), a Phosphor icon, a title of a few words and ONE caption line. A card with `details` shows "N changes" and opens its list in a side pane beside the cards (the cards narrow to two columns; below about 700px the pane takes the width instead, and its X, Escape or a second click on the card puts it away); a card with only a picture opens the picture in the lightbox. The screen's "Select or create a session" hint is hidden while the panel is open. In the list a change is a plain sentence, or an object with `more` (a few words) and `image` (a picture of the real UI): such a change has a caret and opens under its line (its picture box takes 16:10 of its width before it loads, and is not lazy, so opening never makes the page jump), and its picture opens in the lightbox as one gallery with the card's own. Pictures are 16:10 crops, which that box relies on. Escape closes the pane, then folds the panel to its button. On the **first launch after an update** the panel is already open, once; the next launch shows the button again.

### Where the content comes from (decided 2026-11-16, todo pc-1739)

A **committed data file**, `src/changelog/entries.ts`: one entry per release, newest first, pictures in `src/changelog/img/<version>/` imported as vite assets (so they ship inside `dist/`, and the daemon-served page has them too). Nothing is generated in CI and nothing is fetched at runtime: a changelog that needs the network is blank offline, and a CI-written one would make `/release` depend on a screenshot rig.

The entry is **written by hand at release time, from `git log`**:

1. `git log --format='%h %s' tauri-v<previous>..HEAD` and keep only what Joe can see or feel in the UI. Commit subjects start `FEAT:` or `FIX:`; backend, daemon, refactor, test, docs and guard work is never an item.
2. One card per theme, not per commit: group related changes (all the Feed work, all the phone work) into one card and list each change as one plain sentence in its `details` (at most 160 characters). A change that deserves a word more gets the object form with `more` (at most 300 characters) and, where a real screenshot helps, `image` and `alt`; give the big themes (the Feed) such changes and a picture each. Neither the view nor a test caps the card count, so a card per theme and a detail list as long as the work needs; 0.2.171 first shipped with six cards because this step said "two to four items is plenty", and Joe asked where the rest of the work went. A release with no visible change gets no entry (and so no auto-open).
3. Title: a few words in the words Joe would say. Caption: one short line. Details: one plain sentence each. No jargon, no ids, no em dash.
4. Picture (**every card gets one** unless nothing visual exists for it, such as a retry or a protocol change; say which cards stay plain and why in the commit message): a card-level `image` (not only one inside a detail row, which does not sort the card up) of the REAL UI through the view harness, never a mockup. The view lists cards with a picture before cards without one, each group in the entry's own order, so pictured cards sit together at the top; 0.2.172 first shipped with one picture on a detail row and an all-plain grid, and Joe asked why. Add a case to `e2e/view-harness/changelog-assets.view.spec.ts` that mounts the surface and calls `shoot(...)` (it crops to the cards' 16:10 ratio), then run it:

   ```powershell
   $env:CC_CHANGELOG_SHOTS=1; $env:VIEW_HARNESS_PORT=4437; pnpm exec playwright test changelog-assets --workers=1
   ```

   It writes straight into `src/changelog/img/<version>/`. Hide the app behind the surface with the `body { visibility: hidden }` trick the existing cases use, so the picture is only the thing the caption is about.
5. Add the entry at the TOP of `ENTRIES`, with `version` equal to the version being shipped (no "v"), and commit the PNGs with it.

The release step: `/release` bumps the version in its own commit, so the entry goes in the commit BEFORE that bump (the feature commits' own commit, or a `DOCS:`/`FEAT:` commit right ahead of it).

**Release gate (enforced, 2026-11-19):** the release gate must write this release's entry and commit it BEFORE the `VERSION:` commit, version = the one about to ship. 0.2.155 and 0.2.156 shipped with no entry because nothing checked, and the panel topped out at 0.2.154. `tests/whats-new-entry-current.test.mjs` (normal vitest run) now fails when the newest entry in `entries.ts` is older than the newest `VERSION: x.y.z` commit or `tauri-v*` tag git can see; it skips on a shallow checkout (CI) or with no history. A release with no visible change is listed in that test's `NO_ENTRY_ON_PURPOSE` instead of getting a made-up card. The global `/release` skill is outside this repo, so this gate is the repo's own enforcement, not a step in that skill.

### When the panel opens by itself

`setupUpdateToast` already compares the stored `lastSeenAppVersion` with the running version for the "Updated to vX" toast. When they differ it also calls `markUpdatedTo(running)`, which stores `whatsNewPendingVersion` (localStorage; the behaviour it preserves: a launch that never reached the empty screen still shows the panel on the next draw, across restarts) and fires `whats-new-pending` so an empty screen that already drew opens.

- The panel opens only when the pending version **equals the newest entry's version**. An update to a version with no entry opens nothing (never a panel about some other version); the button still works.
- The flag is spent once the opened panel is still attached `SEEN_AFTER_MS` (500 ms) after it was drawn, or at once on the user's own Open or Close click. A draw that the app replaces straight away (the last chat is restored right after the daemon connects) spends nothing, so the panel still opens on the next empty-state draw or the next launch.
- `e2e/view-harness/whats-new.view.spec.ts` reads the newest versions from `entries.ts`, so adding next release's entry needs no spec edit.
- A **fresh install** (nothing stored) records the version and marks nothing, so nobody sees "what changed" for a version they never had.
- The "Updated to vX" toast stays: it appears on every surface, the panel only on the empty one.
- Per machine, not synced: the stored version is the machine's own.

### Phone

The phone-served page imports the same module, so a surface that draws the empty state gets the button. But at phone width the empty pane sits off-screen behind the chats list until a chat is raised, so the phone does not show this screen in practice, and its toast and auto-open are skipped (`setupUpdateToast` returns on `isRemote()`: the version there is the PC's). A narrow desktop window does show it, one card per row (`whats-new.view.spec.ts` covers that).

### Where it lives

- `src/changelog/entries.ts`, `src/changelog/img/`: the content.
- `src/views/sessions/whats-new/whats-new-state.ts`: the pending flag.
- `src/views/sessions/whats-new/whats-new.ts` and `.css`: the block. `paneEmptyStateHtml` (`sessions-helpers.ts`) embeds it; the click listener is installed on import, once, on `document`, because the pane's markup is replaced whole on every daemon-state change (the open/closed state is module state for the same reason).
- Tests: `tests/whats-new-entry-current.test.mjs` (the release gate above), `tests/whats-new.test.mjs`, `e2e/view-harness/whats-new.view.spec.ts` (screenshots with `CC_SHOTS=1`), `e2e/view-harness/changelog-assets.view.spec.ts` (regenerates the pictures).
