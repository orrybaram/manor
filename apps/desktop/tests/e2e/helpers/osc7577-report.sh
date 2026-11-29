#!/bin/sh
# osc7577-report.sh: send a Program resume report (OSC 7577) to this terminal,
# for manual checks and e2e specs.
#
#   osc7577-report.sh [options] <argv...>
#
#   --pid N     the owning process (default: the parent, i.e. the pane's shell
#               when run from its prompt, so the record outlives this script)
#   --cwd DIR   send a cwd key (absolute)
#   --clear     send clear=1 instead of an argv
#   --time T    the report's time (default: now); e.g. 1000000000 to be stale
#   --bad-mac   send a wrong mac (the terminal must ignore it)
#   --need K    send need=K (an unknown key makes the terminal reject it)
#   --out FILE  write the sequence there instead of /dev/tty
#
# Needs OSC7577_TOKEN, as a Manor pane's first process gets it. The token goes
# into the hash on standard input and printf is a builtin, so it never shows
# up in the process list.
set -eu

pid=$PPID
cwd=
clear=
time=
badmac=
need=
out=/dev/tty
while [ $# -gt 0 ]; do
  case "$1" in
    --pid) pid=$2; shift 2 ;;
    --cwd) cwd=$2; shift 2 ;;
    --clear) clear=1; shift ;;
    --time) time=$2; shift 2 ;;
    --bad-mac) badmac=1; shift ;;
    --need) need=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --) shift; break ;;
    *) break ;;
  esac
done

if [ -z "${OSC7577_TOKEN:-}" ]; then
  echo "osc7577-report: OSC7577_TOKEN is not set" >&2
  exit 1
fi

b64() { printf '%s' "$1" | base64 | tr -d '\n'; }

body="pid=$pid:time=${time:-$(date +%s)}"
if [ -n "$clear" ]; then
  body="$body:clear=1"
else
  if [ $# -eq 0 ]; then
    echo "osc7577-report: no argv to report" >&2
    exit 2
  fi
  args=
  for a in "$@"; do
    args="${args:+$args,}$(b64 "$a")"
  done
  body="$body:argv=$args"
fi
[ -n "$cwd" ] && body="$body:cwd=$(b64 "$cwd")"
[ -n "$need" ] && body="$body:need=$need"

if [ -n "$badmac" ]; then
  mac=0000000000000000000000000000000000000000000000000000000000000000
else
  mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-64)
fi
printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac" > "$out"
