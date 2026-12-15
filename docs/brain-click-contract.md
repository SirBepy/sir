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
stdin. The environment has `CLAUDECODE` removed and `BRAIN_GRANT` set. `card-show` carries no grant: it only reads.

### Rules that follow for the verbs

- Ask the daemon **first**, then touch the store. The check is the first thing after argument parsing.
- `import` with neither `--candidate` nor `--personal` is `live`: Conductor passes it only if it ever starts one. Today
  the daemon starts `import --source agent --candidate` (a sub chat's finish, and a session review's findings, both in
  `daemon/brain/feed.rs`) and `import --source agent --personal` (the review's ideas, details and journal bullets, with
  `BRAIN_VAULT` set). Both carry a grant; the `bind` is computed from the arguments it passes.
- A refusal prints a short message that says what to do ("answer the card in Conductor") and never echoes the grant.
- Never write the grant, or the daemon's answer, to a file or a log.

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
