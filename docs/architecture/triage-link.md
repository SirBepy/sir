# Triage link

Read before editing `src-tauri/src/daemon/triage_link/`, `src-tauri/src/daemon/methods/rodge_drafts.rs`, `src/views/sessions/drafts-rodge-editor.ts`, `Settings.triage_link` (`src-tauri/src/types/triage_link.rs`) or anything that lets rodge's events start work in Conductor.

The daemon PULLS rodge's triage events; rodge never pushes (a push to the hook port 27182 has no auth and loses events while Conductor is closed). Design decided 2026-12-11. This slice only reads and records: **no chat is spawned, no worker started, no Jarvis wake queued, and `scheduled-items.json` is untouched** (the daemon stays its only writer). The dive playbook and Send are later slices; the Drafts panel's rodge rows are the last section.

## Flow

1. `triage_link::spawn` (boot, production daemon only: any instance suffix, so a dev or test daemon, never polls and cannot rotate Joe's refresh token) loops `Poller::run_once` every 60 s, 30 s while off, doubling to 15 min on failure.
2. `run_once` reads `Settings.triage_link` fresh (`enabled`, `kill_switch`, `rodge_url`, caps). Off or killed: no call. It rereads before each page and again after rodge answers, so the kill switch stops a poll already under way.
3. `client::list_triage` POSTs the MCP `tools/call list_triage(since, cursor, limit)` with the bearer from `mcp_oauth::access_token` for exactly `rodge_url` (the sign-in Joe made in Settings; no sign-in, no call).
4. `model::parse_page` checks every field: ids match `[A-Za-z0-9-_.:@=+]{1,128}`, urgency and next action are known words, `filedAt` parses, `sensitive` (not sent today) must be a bool when present. A bad item is dropped and counted; a wrong shape fails the poll. Nothing else rodge sends is read, so no sender text can pass through.
5. `apply::apply_events` decides each event oldest first: future-dated (over 5 min ahead) left alone; an id already in `handled` is a duplicate; otherwise the id is marked handled **before** the rule runs, then `rule::evaluate`. A match checks the hourly and daily caps and either records a `Proposal` (ids, rule name, times) or is suppressed. A suppressed mail is handled too and never revived when room opens.
6. `state` saves `triage-link.json` (data dir) atomically after each page, then the log line (`triage link: proposed a dive for message ...`) is written. The file holds the cursor, the start time, up to 5000 handled ids, the dive times and up to 200 proposals. A file that exists but does not parse is moved to `.bad` and the link restarts from now, never from the beginning.

## Rules

- **Rule 1 `urgent_needs_reply`**: urgent AND needs_reply AND not sensitive. Rodge blanks HR, health and pay mail to `needsReply:false, nextAction:none` before it leaves, so the rule also needs a real next step; it also honors a `sensitive: true` flag if rodge ever sends one. Add rules in `rule.rs` only, as pure functions.
- **Rodge lists oldest first** and the cursor follows the newest mail applied, so a page (or a walk across pages) that is not in time order fails the poll before anything is applied.
- **Each mail id is acted on once, ever,** whatever the rule said: a mail skipped as normal and later re-triaged urgent under the same id is not proposed. Rodge returns the newest filing again on purpose (at-least-once), and each call starts 5 min before the cursor because two filings can finish out of order. `handled` makes both harmless. Never a path that records a proposal without marking the id first.
- **Caps** are in `Settings.triage_link`: 2 an hour, 6 a day by default; whatever the setting says, `HARD_MAX_DIVES_PER_HOUR` (10) and `HARD_MAX_DIVES_PER_DAY` (40) win. A dive stamped in the future counts as recent, so a clock set back frees no room. 0 allows nothing.
- **First read starts at the state's own start**, and never further back than 6 h after being off, so turning the link on does not hand it the inbox.
- Backoff is in memory only; the failure line is logged when it changes, never per retry.

## Who is talking to whom

- **The token** is the OAuth access token `mcp_oauth` stored when Joe signed in to rodge in Settings (`mcp-oauth.json`, a plain file in the app data dir like the other session files). It is sent only to `rodge_url`, only if that URL is http(s) on `localhost`, `127.0.0.1` or `[::1]` with no credentials in it, with every resolved address checked to be loopback and the client pinned to those addresses, and with redirects off. Rodge checks the bearer and its `mail.read` scope on every call. It is never logged, saved in `triage-link.json`, or put in an error (`FetchError`'s Display is fixed text). Bodies are capped at 1 MiB, pages at 200 items, a poll at 5 pages, a call at 15 s.
- **Transport is plain HTTP on loopback, no TLS.** The link proves Conductor to rodge (the token). It does NOT prove rodge to Conductor: Conductor trusts whatever answers on `localhost:5190`.
- **What a hostile process on this PC could do.** Running as Joe, it can already read `mcp-oauth.json` and `settings.json`, which is far more than this link gives it. A process that binds rodge's port while rodge is down would be sent the bearer (valid up to an hour, mail.read scope) and could feed fake events; the same is true of the project-MCP proxy. What the link then does with fake events: ids only, enum-checked, once each, at most the hard caps, and only a record plus a log line. It could raise the caps or turn the link on by editing `settings.json`, still bounded by the hard ceilings. It cannot start a chat or reach the daemon's RPC through this link, which adds no method and no `TRANSPORT_TABLE` row. Before any later slice lets a proposal start a worker, pin rodge's identity (something stronger than the port) and re-read this section.
- **Not built here**: a Settings screen (turn it on by editing `triage_link` in `settings.json`), a status RPC, the Jarvis voice. The setting is machine-local (`MACHINE_LOCAL_KEYS`).

## rodge drafts in the Drafts panel

Joe's mail drafts live in rodge, and the text of each lives in his Gmail Drafts. The Drafts panel shows them as **pointer rows** and reads the text **live, only when a row is opened**. Design decided 2026-12-11 (Joe: "i need to ultimately be able to do it just from conductor if i want to"). There is no Send here: that is the next slice.

### Flow

1. The panel's `refresh()` calls the `rodge_drafts_list` RPC. The daemon asks rodge's `list_drafts` tool (scope `drafts.write`) and returns rows: id, kind (`reply` or `new`), inbox, created time, and for a reply the conversation's subject and the sender. A new mail has neither until opened. Rodge keeps no draft text, so the list cannot carry any.
2. Opening a row calls `rodge_draft_read` (rodge's `read_draft`, which reads Gmail live): To, Cc, subject, text, `lossy`. The result lives in the open card's DOM only.
3. Save, Ctrl+S or Back calls `rodge_draft_update` (rodge's `update_draft`, text only) and then reads the draft again, so the card shows what Gmail now holds. A draft rodge marks `lossy` (formatting only Gmail can keep) is read-only here.

### Rules

- **Never stored.** No file, setting, cache, log line or event carries a subject, sender or text. The panel keeps the pointer rows in memory for the open panel and the card's text in its DOM; closing drops both.
- **Untrusted text.** Everything rodge returns came from mail or from a model. Rows go through `escapeHtml`; the card sets the text as a textarea `value` and recipients and subject through `escapeHtml`. Never `innerHTML` a rodge string, never render it as markdown. `drafts-rodge.view.spec.ts` pins this with a hostile `<img onerror>` body.
- **The daemon checks the shape.** `parse_list` and `parse_detail` check every field (a uuid id, kind `reply`/`new`, string lengths, `lossy` a bool); a bad row is dropped, a wrong shape fails the call. A failure is a fixed sentence (`FetchError`'s Display), never rodge's own words.
- **One door to rodge.** All calls go through `triage_link::client::call_tool`: loopback address only, every resolved address pinned, no redirect, no proxy, the bearer from the Settings sign-in for exactly `Settings.triage_link.rodge_url`. The panel needs only `triage_link.kill_switch` to be off, not `enabled` (that gates the poll); a dev or test daemon (any instance suffix) makes no call, so it cannot rotate Joe's refresh token.
- **Desktop pipe only.** The three methods have no `TRANSPORT_TABLE` row, so a phone or peer machine cannot read draft text through the daemon.
- **A closed or signed-out rodge shows nothing** in the panel; an answer rodge got wrong shows one quiet line.
- The panel's count (the Drafts icon on the split strip) includes rodge's waiting drafts.

### Not built

Send, Discard, new draft, a live refresh event (the list reloads on open, window focus and after a save), phone access.
