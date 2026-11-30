/**
 * Split a POSIX shell command line into words the way `sh` would, without
 * expanding anything. Each word keeps both its source text (`raw`, quotes and
 * all, safe to paste back into a line) and what the program receives as its
 * argument (`value`, quotes removed, `$VAR` left as written).
 *
 * An unquoted operator (`;`, `&`, `|`, `<`, `>` or a newline) or a `#` that
 * starts a word ends the words: the caller gets an `op` token there, since
 * what follows is no longer this command's arguments.
 *
 * A construct whose word boundaries this reader can't be sure of in every
 * shell Manor types into (bash, zsh, fish) gives null rather than a guess:
 * `$'…'`, `$"…"`, a backtick, `$(`, `<(`/`>(`, an unquoted `(`, `)`, `{` or
 * `}`, or a backslash inside single quotes (an escape in fish). Before an
 * operator, that is: the words after one aren't read.
 */

export interface ShellWord {
  raw: string;
  value: string;
}

export type ShellToken = ShellWord | { op: string };

const OPERATOR = /[;&|<>\n]/;
/** Unquoted characters that start something this reader doesn't parse. */
const UNSURE = /[`(){}]/;

/**
 * The command's words up to its first operator; null for an unterminated
 * quote, a trailing `\`, or a construct it can't be sure of.
 */
export function shellWords(line: string): ShellToken[] | null {
  const tokens: ShellToken[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if ((c === "<" || c === ">") && line[i + 1] === "(") return null;
    if (OPERATOR.test(c) || c === "#") {
      tokens.push({ op: c === "#" ? "#" : line.slice(i).match(/^[;&|<>\n]+/)![0] });
      return tokens;
    }
    const start = i;
    let value = "";
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "\t" || OPERATOR.test(ch)) break;
      if (UNSURE.test(ch) || (ch === "$" && /['"(]/.test(line[i + 1] ?? ""))) return null;
      if (ch === "\\") {
        if (i + 1 >= line.length) return null;
        // A backslash-newline is a line continuation: no character at all.
        if (line[i + 1] !== "\n") value += line[i + 1];
        i += 2;
      } else if (ch === "'") {
        const end = line.indexOf("'", i + 1);
        if (end < 0 || line.slice(i + 1, end).includes("\\")) return null;
        value += line.slice(i + 1, end);
        i = end + 1;
      } else if (ch === '"') {
        i++;
        for (;;) {
          if (i >= line.length) return null;
          const q = line[i];
          if (q === '"') break;
          if (q === "`" || (q === "$" && line[i + 1] === "(")) return null;
          if (q === "\\" && i + 1 < line.length && '$`"\\\n'.includes(line[i + 1])) {
            if (line[i + 1] !== "\n") value += line[i + 1];
            i += 2;
          } else {
            value += q;
            i++;
          }
        }
        i++;
      } else {
        value += ch;
        i++;
      }
    }
    tokens.push({ raw: line.slice(start, i), value });
  }
  return tokens;
}
