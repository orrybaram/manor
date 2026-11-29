/**
 * `__manor_resume`, the shell function a restored pane's shell runs a resume
 * record with, for Manor's zsh and bash rc files.
 *
 * The command never becomes shell text. The daemon writes it as data to
 * `~/.manor/resume/run/$MANOR_PANE_ID` (see `runFileContents`) and types
 * only the function's fixed name at the shell's first prompt, after the
 * user's startup files have run. The function reads the file once and
 * removes it, changes to the directory, finds the program on PATH itself —
 * so an alias, function or builtin of the same name never runs in its place,
 * and `eval` never parses an argument — and runs it in the foreground with
 * each element as one argument, the program's own name as its argv[0].
 */

import { RUN_FILE_MAGIC } from "./store";

/**
 * What the daemon types to start a resume: Ctrl-U to clear anything half
 * typed at the prompt, then the function's name alone.
 */
export const RESUME_TRIGGER = "\x15 __manor_resume\r";

/** The zsh definition, for the generated `.zshrc`. */
export function zshResumeFunction(): string {
  return `
# Run the command a restored pane resumes (OSC 7577), read once from a file
# Manor wrote: never parsed as shell text, never an alias, function or builtin.
__manor_resume() {
  emulate -L zsh
  local f="$HOME/.manor/resume/run/$MANOR_PANE_ID" line prog
  local -a lines
  [[ -n $MANOR_PANE_ID && -f $f && ! -L $f && -O $f ]] || return 1
  while IFS= read -r line; do lines+=("$line"); done < "$f"
  command rm -f -- "$f"
  [[ \${lines[1]} == ${RUN_FILE_MAGIC} && \${#lines} -ge 3 ]] || return 1
  if [[ -n \${lines[2]} ]]; then builtin cd -- "\${lines[2]}" || return 1; fi
  if [[ \${lines[3]} == /* ]]; then
    prog=\${lines[3]}
  else
    prog=$(whence -p -- "\${lines[3]}") || { print -ru2 -- "manor: \${lines[3]}: command not found"; return 127; }
  fi
  ARGV0=\${lines[3]} "$prog" "\${(@)lines[4,-1]}"
}
`;
}

/** The bash definition, for Manor's `--rcfile`. Works in bash 3.2. */
export function bashResumeFunction(): string {
  return `
# Run the command a restored pane resumes (OSC 7577), read once from a file
# Manor wrote: never parsed as shell text, never an alias, function or builtin.
__manor_resume() {
  local f="$HOME/.manor/resume/run/$MANOR_PANE_ID" line prog
  local -a lines=()
  [[ -n $MANOR_PANE_ID && -f $f && ! -L $f && -O $f ]] || return 1
  while IFS= read -r line; do lines+=("$line"); done < "$f"
  command rm -f -- "$f"
  [[ \${lines[0]} == ${RUN_FILE_MAGIC} && \${#lines[@]} -ge 3 ]] || return 1
  if [[ -n \${lines[1]} ]]; then builtin cd -- "\${lines[1]}" || return 1; fi
  if [[ \${lines[2]} == /* ]]; then
    prog=\${lines[2]}
  else
    prog=$(type -P -- "\${lines[2]}") || { printf 'manor: %s: command not found\\n' "\${lines[2]}" >&2; return 127; }
  fi
  (exec -a "\${lines[2]}" "$prog" "\${lines[@]:3}")
}
`;
}
