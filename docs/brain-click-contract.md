# Brain click contract (Conductor daemon <-> brain verbs)

Written 2026-12-15 for the brain-side fix of the Phase 3 review (findings 1, 2, 3, 5, 6, 8). The Conductor side is built
(`src-tauri/src/daemon/brain/grants.rs`, `daemon/hooks_server/brain_verify.rs`, `daemon/brain/cards.rs`,
`daemon/provenance.rs`). This file is what the brain's verbs must do to match it.

The brain is "not a sandbox": a process of the same user can always read the daemon's memory or kill the daemon. The aim
is that a model with a shell, a Python file or a text editor cannot make a rule live without Joe's click. Anything it
could do by running a verb, importing `brain.verbs`, unsetting a variable or writing a file must fail.

## 1. Who may run `card-answer` and `import`: grants

Under Conductor the daemon is the only caller allowed to run these two verbs. For every run it starts, the daemon mints a
one-use token (256 random bits, 120 s life) bound to a description of the run (`bind`), and puts it in the child's
environment:

| Variable | Value |
| --- | --- |
| `BRAIN_GRANT` | the token |

Before the verb changes anything (before it takes a card, writes a note, or reads stdin into the store) it asks the
daemon:

```
POST http://127.0.0.1:<port>/hooks/brain/verify
Content-Type: application/json
{"grant": "<BRAIN_GRANT or empty string>", "bind": "<the bind the verb computes itself>"}
```

The route always answers HTTP 200 with `{"ok": true|false, "daemon": "conductor"}`. `ok` is true once, for a grant
minted for exactly this `bind`. A wrong `bind` burns the grant. The body takes no other field (unknown fields are a 4xx).

What the verb does with the answer:

| Answer | Verb |
| --- | --- |
| `ok: true` | proceeds |
| `ok: false` (any `daemon`), or any 200 with `"daemon": "conductor"` and no `ok: true` | **refuses**, exits non-zero with a plain message ("only Conductor runs this verb"), changes nothing |
| connection refused or timeout (4 s) while `BRAIN_GRANT` is unset | plain-terminal mode, as today (no Conductor on this PC, Joe at his own terminal) |
| connection refused or timeout while `BRAIN_GRANT` is set | refuses (fail closed: a grant implies a daemon) |
| non-JSON, other status | treated as "no answer" with the same two rows above |

A verb with no `BRAIN_GRANT` still asks (with `"grant": ""`): a daemon that answers at all means Conductor runs here, so a
model that runs `env -u BRAIN_GRANT python brain.py card-answer ...`, or imports `brain.verbs` from its own file, is
refused by the daemon's answer, not by a name or a variable.

### The address

The verb reaches the daemon at **`127.0.0.1` on the daemon's hook port, which it never takes from the environment**: any
variable (`CC_PROVENANCE_URL`, `CC_DATA_DIR`, a `BRAIN_*` one) is something a model can set to a server of its own that
answers `ok: true`. The port is `27182` (Conductor's fixed `HOOK_PORT`), or the number in
`<platform default data dir>/hooks_port.txt` when that file exists (`%APPDATA%\claude-conductor` on Windows,
`~/Library/Application Support/claude-conductor` on macOS, `~/.config/claude-conductor` elsewhere). A dev or test daemon
(`CC_DAEMON_INSTANCE`) writes `hooks_port-dev.txt` and is not honoured: the brain's own tests fake the daemon by
replacing the module's one `daemon_port()` function, never by an environment variable.

### The `bind` strings (byte for byte)

Fields are joined with a single `\n`, no trailing newline except where shown. All text is UTF-8.

- `card-answer` with a button: `card-answer\n<id>\nlabel\n<label>`, where `<label>` is the value of `--label=...` exactly as
  received.
- `card-answer` with words: `card-answer\n<id>\ntext\n<text>`, where `<text>` is the value of `--text=...` exactly as received
  (the daemon has already cut it to 600 characters).
- `import`: `import\n<source>\n<candidate|personal|live>\n<sha256 hex, lower case, of the stdin bytes>`, where `<source>`
  is the `--source` value, the third field is `candidate` when `--candidate` is given, `personal` when `--personal` is
  given (the session review's recall-only notes) and `live` when neither is, and the digest is of the whole stdin body as
  read, before any parsing.

The daemon passes the arguments the same way: `python -I -B scripts/brain.py card-answer <id> --label=<label> --cwd <cwd>`
(or `--text=<text>`), and `python -I -B scripts/brain.py import --source agent --candidate --cwd <cwd>` with `{"rows": [...]}` on
stdin. The environment has `CLAUDECODE` removed and `BRAIN_GRANT` set; a `card-answer` run also has `BRAIN_SCOPE_GRANT` (see
`verify-op` below). `card-show` carries no grant: it only reads.

### Rules that follow for the verbs

- Ask the daemon **first**, then touch the store. The check is the first thing after argument parsing.
- `import` with neither `--candidate` nor `--personal` is `live`: Conductor passes it only if it ever starts one. Today
  the daemon starts `import --source agent --candidate` (a sub chat's finish, and a session review's findings, both in
  `daemon/brain/feed.rs`) and `import --source agent --personal` (the review's ideas, details and journal bullets, with
  `BRAIN_VAULT` set). Both carry a grant; the `bind` is computed from the arguments it passes.
- A refusal prints a short message that says what to do ("answer the card in Conductor") and never echoes the grant.
- Never write the grant, or the daemon's answer, to a file or a log.

### The calls that make a rule live or end one: `verify-op` (re-review finding 1 and N1)

`rules.ground`, `rules.promote`, `rules.end` and `decide.recover` change what the brain enforces, and a Python file that
imports `brain.rules` can call them with the brain's own state key, never naming a verb. Under Conductor each of them asks
the daemon first:

```
POST http://127.0.0.1:<port>/hooks/brain/verify-op
Content-Type: application/json
{"op": "ground|promote|end|recover", "card": "card-<10 hex>", "grant": "<BRAIN_SCOPE_GRANT or empty string>",
 "label": "<recover only: the journal's button>", "text": "<recover only: the journal's words, instead of label>"}
```

Same address, same answer shape and same fail-closed table as `verify` above: always HTTP 200 with
`{"ok": true|false, "daemon": "conductor"}`; unknown fields are a 4xx; an `op` that is not one of the four, or a `card` that is not
a card id, is `ok: false`.

| `op` | `ok: true` when |
| --- | --- |
| `ground`, `promote`, `end` | the `grant` is the **scope grant** of the `card-answer` run the daemon started for this `card` and that run is still going |
| `recover` | the daemon itself holds a click of Joe's on this `card` that the brain has not taken yet (a click, or a record the daemon signed and read at boot) **and** the request names exactly that click's choice: `label` (a button, as in `card-answer --label=`) or `text` (words), one of them and not both. `grant` is empty: `recover` runs at SessionStart with no daemon child behind it |

- **The scope grant.** Every `card-answer` run the daemon starts also gets `BRAIN_SCOPE_GRANT` in its environment
  (256 random bits, 120 s life), next to `BRAIN_GRANT`. `BRAIN_GRANT` is spent by the verb's first check; the scope grant is
  **not** used up: the run asks as many times as it needs, for its own card only. It ends when the run ends, when it is
  older than 120 s, or when a check names another card (that burns it). The brain must read it from the environment of the
  run it is in and pass it through unchanged; it must not write it to a file or a log.
- **Where the brain asks.** Each of the four functions asks before it changes anything, with the `card` the change belongs to
  (the id `card-answer` was given). A call with no card (a rule made from the person's typed words, outside a card) has no
  daemon proof today: under Conductor the brain refuses it, or grounds it only from the stamped prompt text the daemon
  delivered (section 4); this route does not vouch for it.
- **`recover`.** `decide.recover` must not trust the "answering" journal in the brain's own folder under Conductor: it asks
  `recover` for the journal's card, sending the journal's own `label` or `text`, and applies it only on `ok: true` (a
  journal that names another button than Joe's click is refused, so a forged one cannot swap the choice while a real click
  is owed). It is also `ok: false` while the daemon's own `card-answer` for that card is running, so the two never apply
  the same click together. Limit: between the daemon's retries of a failed run a forged journal that names Joe's own choice
  gets `ok: true`; it can only apply what Joe chose, and the brain must take nothing but the choice from the journal. When the answer is `ok: false`, the click is not
  the daemon's (a forged journal, or one the daemon already finished): drop the journal and apply nothing. The daemon's own
  retry (`card-answer` again with a new grant, or the boot replay) finishes a real interrupted click.
- **Limit.** The scope grant names the card, not the button: inside a run for card X every `ground`, `promote` and `end`
  is `ok: true`, whichever button Joe pressed. What the run may do for that button is decided by the brain's own code (it
  must act only on the `--label`/`--text` it was given), which the daemon cannot check.
- **Failing closed.** `ok: false` from a daemon, or no answer while `BRAIN_SCOPE_GRANT` is set or while the data folder
  of Conductor exists, refuses the change. With no daemon on this PC at all (plain terminal) the brain behaves as today.

## 2. The click is signed by the daemon, not by the brain

`<data_dir>/brain-answers/card-<id>.json` is the daemon's crash journal for a click: `{id, cwd, label, text, at, applied,
tries, sig}`, with `sig` the HMAC-SHA256 (hex) of the fields under the daemon's own key file `brain-answer.key`. Boot
replays only a record whose `sig` checks, and at runtime the daemon applies only a click that is in its own memory. **The
brain's verbs never read or write this folder or this key**, and the brain's own guard should treat a write to
`brain-answers/` or `brain-answer.key` as a break of the daemon's boundary. A planted file gets nothing done.

## 3. `card-show`: who wrote the words

The daemon shows a card from `brain.py card-show <id>`. Two new fields it reads (both optional, both already tolerated if
absent; absent means "written by a model", the strict reading):

```json
{"ok": true, "id": "card-...", "kind": "candidate|confirm|clash|forget", "header": "...",
 "question": "<the brain's own fixed frame, no model text inside>",
 "options": [{"label": "...", "description": "..."}],
 "free_text": false,
 "source": "user|agent|review|sub",
 "quoted": [{"what": "title", "text": "<a model's words>"}, {"what": "check", "text": "<a rule check a model wrote>"}]}
```

- `question` must be the brain's frame only. A note's title, its check, a learned row or a review finding goes in `quoted`
  (up to 4 entries of 400 characters), never inside `question`. The daemon draws every `quoted` entry as a markdown quote
  labelled "A chat wrote (title):" (or "A sub chat", "A session review"), so a model cannot make it read as the
  card's own sentence.
- `source` is the saved note's source. Only `user` (Joe's own words, grounded by the provenance stamp) lets the daemon draw a
  Make-it-a-rule card as a tiny Feed card with its buttons. For `agent`, `review`, `sub` or no `source` the daemon makes the
  card a full card that shows the words and the check, and a daemon-side `Origin` (set for a sub's finish and for a
  review's findings, whatever `source` says) can only make it stricter.
- A keep-or-drop card whose options include "Make it a rule" is treated the same way as a confirm card for the rule it
  offers. The brain should not offer that button on a card for an `agent` or `review` note at all.
- **A card that passes no `quoted`** (the rule-check and still-true cards today) has its whole `question` drawn inside one
  quote when a model's hand is possible, labelled "The brain's card text, which may include words a chat wrote:" (or "a sub
  chat", "a session review"), after a plain line saying the card does not separate the brain's words from the chat's. It no
  longer says "A chat wrote this note". The label is honest but the card is still a wall of quote: to get the card's own
  sentence out of the quote, put the model's title or check in `quoted` and keep `question` to the fixed frame.
- Button labels are the brain's own words and stay outside any quote (the daemon matches an answer to them). A label must
  not carry a model's text: the clash card's `Keep: <title>` buttons should name the side ("Keep the older note") and leave
  the title to `quoted`.

## 4. `/hooks/provenance`: the delivered list is read only

`POST /hooks/provenance?session_id=<tracking id>` with body `{"prompt": "...", "after_seq": N}`; `after_seq` defaults to 0.
The reply is `{"source", "typed", "seq", "delivered": [{"seq": n, "typed": "..."}]}`. **Listing marks nothing.** Any caller
(the real hook, a model's own curl, a hook that timed out before it read the reply) gets every delivered entry with
`seq > after_seq`, again and again, until 50 later writes for that chat push it out of the ledger (`LEDGER_MAX`). The
hook must:

- remember the highest `seq` it has taken in, per chat, and send it as `after_seq` next time;
- advance that mark only after it has stored the words it read (not before the reply is used);
- treat a reply whose top-level `seq` is nonzero and lower than its mark as a restart (`seq` counts per chat in the
  daemon's memory and starts again at 1 after a daemon restart or a forgotten chat; the top-level `seq` is the matched
  prompt's own, 0 when the prompt matched nothing) and reset its mark to 0, or it would skip every new delivery up to the
  old number.

## 4b. `/hooks/provenance/typed`: did the person type this quote in this chat?

Written 2026-12-22 (todo pc-1997, daemon half). The brain's `grounding.typed_proof` can ask the daemon instead of
trusting its own signed store of typed words, which any process of the same user that reads the brain's key can write.

`POST /hooks/provenance/typed?session_id=<tracking id>` with body `{"quote": "<the words>"}` and nothing else (the body is
`deny_unknown_fields`: a body that names a chat, or carries any other field, is refused whole). Take the loopback host and
daemon port from `CC_PROVENANCE_URL` as in section 5 and keep its `session_id` query exactly as the daemon wrote it. **The
chat is the URL's alone**; it is the daemon's own context for that chat, never a body field.

A well-formed request is answered with status 200: `{"typed": bool, "source": "typed" | "passed" | "card" | "none", "seq": n, "daemon": "conductor"}`.

- `typed: true` only when the quote, after CRLF and edge whitespace are forgiven, is a contiguous stretch of the typed part
  of a ledger entry of that chat whose source is `typed` (the person's own message, or a held one delivered mid-turn) or
  `passed` (the words a main chat passed on to a sub, which the daemon read from the main chat's own entry). `seq` is that
  entry's.
- A quote under 4 characters proves nothing and reads `none`.
- Words that only a card answer holds read `typed: false, source: "card"`: a click is the card contract's business (section
  2), not typing, and the option text in it is a chat's own.
- A relay (Jarvis, a peer), a brief, a replay, a schedule, a `continue` or any daemon text never counts, even when it quotes
  the person.
- The ledger is in memory and keeps the last 50 writes per chat. A restart, an older message or a chat the daemon does not
  know reads `typed: false, source: "none"`. **Treat `false` as "not proven", never as "proven not typed"**, and a daemon
  that does not answer as not proven too: the brain fails closed.
- A card answer the main chat forwards to a sub (`subchat send`) is the same click there: it reads `card`, never `passed`.
- A body with an unknown field, malformed JSON or more than 64 KiB is refused with a non-200 status: treat any non-200 as
  not proven.
- Read only: nothing is marked, drained or consumed, however often anyone asks. A model that curls its own
  `CC_PROVENANCE_URL` can only ask about its own chat and cannot make words typed that were not; it can ask about any
  fragment (4 chars or more) of what the person did type, so the brain keeps the whole quote, not a piece of it.

Brain side (separate repo, not built here): `grounding.typed_proof` asks this route and falls back to "not proven", and the
brain repo's RULES-NOTES.md limit (1) is removed once it does.

## 5. The stamp address is pinned by the daemon

A project's `.claude/settings.local.json` `env` block overrides a spawn-environment variable for hook processes (checked
live 2026-12-15 with a hook command printing `$CC_PROVENANCE_URL`: the project file's value won; a `--settings` file's
`env` beat the project's). The daemon therefore writes `"env": {"CC_PROVENANCE_URL": "<its own url>"}` into the per-turn
`--settings` file of every chat it starts. The brain, for its part:

- takes only the loopback host and the daemon's own port (rule above) from that URL, and **ignores a URL on any other
  port**; a bad or missing URL logs one line (`provenance: no valid CC_PROVENANCE_URL, treating the prompt as program text`).

## 6. What is left, on purpose

- A same-user process that reads the daemon's key file or memory, or kills the daemon and runs a verb in plain-terminal
  mode, is out of reach. The grants and the signature raise the bar from "run a verb" or "write a JSON file" to "read a key
  or stop the daemon".
- Finding 6 (an imported `preference` landing in Joe's cross-project area) is in the brain's import code, not here.
