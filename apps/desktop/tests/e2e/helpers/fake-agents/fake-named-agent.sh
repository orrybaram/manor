#!/bin/bash
#
# A stand-in for Gemini CLI, Copilot CLI or Crush: the kinds Manor detects by
# process name and doesn't hook. Run through one of the links next to it
# (`gemini`, `copilot`, `crush`), so the pane's foreground process carries
# that name and the Pane facts extractor reads it as that Agent kind.
#
# Unless FAKE_AGENT_NO_HOOKS=1, it also reports a session start, a prompt and
# a stop to Manor's hook listener with `kind=<name>`, as a hooked agent would,
# so the pane gets an Agent of that kind in the sidebar and
# `manor get-resume-command` has a session to resume. The session id is the
# one it was resumed with (`--resume <id>` / `--session <id>` / `-s <id>`),
# else FAKE_AGENT_SESSION, else a fresh one. It prints its argv, then holds
# the pane until it reads "exit".
#
# The hook target is found as fake-agent-kind.sh finds it: the port file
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

hook() {
  [ "${FAKE_AGENT_NO_HOOKS:-}" = "1" ] && return 0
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

hook SessionStart
hook UserPromptSubmit
hook Stop
printf '\033[32mfake %s agent ready\033[0m\n' "$kind"
printf 'argv:'
printf ' %q' "$@"
printf '\nsession: %s\n' "$session"

while IFS= read -r line; do
  [ "$line" = "exit" ] && break
done

hook SessionEnd
