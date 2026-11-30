#!/bin/bash
#
# A stand-in for Gemini CLI, Copilot CLI or Crush: the kinds Manor detects by
# process name and doesn't hook. Run through one of the links next to it
# (`gemini`, `copilot`, `crush`), so the pane's foreground process carries
# that name and the Pane facts extractor reads it as that Agent kind.
#
# Unless FAKE_AGENT_NO_HOOKS=1, it reports a session start, a prompt and a
# stop, so the pane gets an Agent of that kind in the sidebar and
# `manor get-resume-command` has a session to resume:
# - gemini and copilot run the hook commands Manor installed for them
#   (`hooks` in ~/.gemini/settings.json, ~/.copilot/hooks/manor.json; see
#   electron/agent-hook-configs.ts) with a payload shaped like the real CLI's,
#   as the real CLI would;
# - crush, which has no hooks, and either of the others when no hook is
#   installed, post straight to Manor's hook listener with `kind=<name>`.
# The session id is the one it was resumed with (`--resume <id>` /
# `--session <id>` / `-s <id>`), else FAKE_AGENT_SESSION, else a fresh one.
# It prints its argv, then holds the pane until it reads "exit".
#
# The listener is found as fake-agent-kind.sh finds it: the port file
# (port, then token), else MANOR_HOOK_PORT / MANOR_HOOK_TOKEN.

set -u

kind="$(basename "$0")"
session="${FAKE_AGENT_SESSION:-}"
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  case "${args[$i]}" in
    --resume | -r | --session | -s) session="${args[$((i + 1))]:-$session}" ;;
    --resume=* | --session=*) session="${args[$i]#*=}" ;;
  esac
done
[ -n "$session" ] || session="fake-${kind}-$$-$RANDOM"

port=""
token=""
port_file="${MANOR_HOOK_PORT_FILE:-$HOME/.manor/hook-port}"
if [ -r "$port_file" ]; then
  port=$(sed -n 1p "$port_file" | tr -d '[:space:]')
  token=$(sed -n 2p "$port_file" | tr -d '[:space:]')
fi
if [ -z "$port" ]; then
  port="${MANOR_HOOK_PORT:-}"
  token="${MANOR_HOOK_TOKEN:-}"
fi

# The command Manor installed for this kind's event $1, or nothing.
installed_hook() {
  command -v node >/dev/null 2>&1 || return 0
  KIND="$kind" EVENT="$1" node -e '
    const fs = require("fs"), path = require("path"), home = process.env.HOME;
    const { KIND, EVENT } = process.env;
    try {
      if (KIND === "gemini") {
        const s = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "settings.json"), "utf8"));
        for (const g of (s.hooks && s.hooks[EVENT]) || [])
          for (const h of g.hooks || []) if (h.name === "manor") { console.log(h.command); process.exit(0); }
      } else if (KIND === "copilot") {
        const dir = process.env.COPILOT_HOME || path.join(home, ".copilot");
        const f = JSON.parse(fs.readFileSync(path.join(dir, "hooks", "manor.json"), "utf8"));
        const e = (f.hooks && f.hooks[EVENT]) || [];
        if (e[0] && e[0].bash) console.log(e[0].bash);
      }
    } catch {}
  ' 2>/dev/null
}

# Run this kind's installed hook for its own event $1 with payload $2, the
# way the real CLI does. Fails when none is installed.
run_installed() {
  local cmd
  cmd=$(installed_hook "$1")
  [ -n "$cmd" ] || return 1
  printf '%s' "$2" | sh -c "$cmd"
}

# One lifecycle step: $1 is Manor's event, $2 gemini's, $3 copilot's.
hook() {
  [ "${FAKE_AGENT_NO_HOOKS:-}" = "1" ] && return 0
  local cwd now
  cwd=$(pwd)
  now=$(date +%s)
  case "$kind" in
    gemini)
      run_installed "$2" "{\"hook_event_name\":\"$2\",\"session_id\":\"$session\",\"cwd\":\"$cwd\",\"transcript_path\":\"\"}" && return 0 ;;
    copilot)
      run_installed "$3" "{\"sessionId\":\"$session\",\"cwd\":\"$cwd\",\"timestamp\":${now}000}" && return 0 ;;
  esac
  post "$1"
}

post() {
  [ -n "$port" ] || { echo "fake-${kind}: no hook port" >&2; return 0; }
  [ -n "${MANOR_PANE_ID:-}" ] || { echo "fake-${kind}: no MANOR_PANE_ID" >&2; return 0; }
  curl -sS -o /dev/null -G "http://127.0.0.1:${port}/hook/event" \
    -H "x-manor-hook-token: ${token}" \
    --data-urlencode "paneId=${MANOR_PANE_ID}" \
    --data-urlencode "sessionId=${session}" \
    --data-urlencode "kind=${kind}" \
    --data-urlencode "eventType=$1" \
    || true
}

printf '\033]0;%s\007' "${FAKE_AGENT_TITLE:-fake ${kind} agent}"

hook SessionStart SessionStart sessionStart
hook UserPromptSubmit BeforeAgent userPromptSubmitted
hook Stop AfterAgent agentStop
printf '\033[32mfake %s agent ready\033[0m\n' "$kind"
printf 'argv:'
printf ' %q' "$@"
printf '\nsession: %s\n' "$session"

while IFS= read -r line; do
  [ "$line" = "exit" ] && break
done

hook SessionEnd SessionEnd sessionEnd
