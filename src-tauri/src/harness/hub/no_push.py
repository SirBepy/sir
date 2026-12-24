"""Refuses `git push` for a chat run through a harness (Gemini). A PreToolUse hook:
the Claude-shaped payload arrives on stdin, exit 2 plus stderr refuses the call.

A push needs a Claude chat's test pipeline and Joe's own hand, so no harness chat
pushes. Written into the hub (hooks/scripts) by Conductor at every chat start; the
copy in the app's source is the one to edit."""
import json
import re
import sys

try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(0)

if data.get("tool_name") not in ("Bash", "PowerShell"):
    sys.exit(0)
command = (data.get("tool_input") or {}).get("command") or ""

# `git`, any run of global options (`-C dir`, `-c k=v`, `--no-pager`, `-P`), then `push`.
GIT = (
    r"(?:^|[;&|(`'\"\s])(?:\S*[\\/])?git(?:\.exe)?"
    # The alternatives are mutually exclusive on the token that follows the dash(es), so a
    # long run of flags that never reaches `push` fails in linear time. A bare `-C`/`-c`
    # takes its value; `-\S+` covers the rest (`-P`, `-Cdir`, `--no-pager`, `--a=b`).
    r"(?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)\s+\S+"
    r"|-(?![Cc]\s)(?!-(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)\s)\S*))*"
)
# Case-insensitive: Windows runs `Git.exe push` and `GIT push` as the same program.
PUSH = re.compile(GIT + r"\s+push(?:[\s;&|)\"'`]|$)", re.I)
# `git "push"`: the quote stripping below would turn it into `git ""`.
PUSH_QUOTED = re.compile(GIT + r"\s+[\"']push[\"']", re.I)
# Text inside quotes is data (a commit message that says "git push"), unless the quote
# is the body of a nested shell.
STRIPPED = re.sub(r"\"[^\"]*\"|'[^']*'", '""', command)
NESTED_SHELL = re.compile(r"\b(?:ba|z|da)?sh\b.*\s-c\b|powershell|pwsh|cmd(?:\.exe)?\s+/c|Invoke-Expression|\biex\b|\beval\b", re.I)

if PUSH.search(STRIPPED) or PUSH_QUOTED.search(command) or (NESTED_SHELL.search(command) and PUSH.search(command)):
    sys.stderr.write(
        "git push is refused in this chat. Commit your own files through the commit script and "
        "stop there: Joe pushes.\n"
    )
    sys.exit(2)
sys.exit(0)
