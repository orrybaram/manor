import { describe, it, expect } from "vitest";

import { shellWords } from "./shell-words";

const values = (line: string) => shellWords(line)?.map((t) => ("op" in t ? { op: t.op } : t.value));
const raws = (line: string) => shellWords(line)?.map((t) => ("op" in t ? t.op : t.raw));

describe("shellWords", () => {
  it.each([
    ["claude  --model opus", ["claude", "--model", "opus"]],
    [`claude -c "fix the tests"`, ["claude", "-c", "fix the tests"]],
    [`a 'b c' "d e"f`, ["a", "b c", "d ef"]],
    [`a 'it'"'"'s'`, ["a", "it's"]],
    [`a "say \\"hi\\"" "\\$HOME" "\\n"`, ["a", `say "hi"`, "$HOME", "\\n"]],
    ["a b\\ c \\'d", ["a", "b c", "'d"]],
    [`a "$HOME/x" --x='{"k": 1}'`, ["a", "$HOME/x", `--x={"k": 1}`]],
    ["a b#c", ["a", "b#c"]],
    ["", []],
  ])("splits %s", (line, expected) => {
    expect(values(line)).toEqual(expected);
  });

  it("keeps each word's source text", () => {
    expect(raws(`FOO='a b' claude --append-system-prompt "be terse"`)).toEqual([
      "FOO='a b'",
      "claude",
      "--append-system-prompt",
      `"be terse"`,
    ]);
  });

  it("ends at an unquoted operator or comment, not a quoted one", () => {
    expect(values("claude --verbose && echo done")).toEqual(["claude", "--verbose", { op: "&&" }]);
    expect(values("claude|tee log")).toEqual(["claude", { op: "|" }]);
    expect(values("claude # note")).toEqual(["claude", { op: "#" }]);
    expect(values(`claude "a && b; c|d"`)).toEqual(["claude", "a && b; c|d"]);
  });

  it.each([
    ["ANSI-C quoting", "claude --append-system-prompt $'\\''x' $'\\''y' --model 'a;echo INJECTED;' --effort \\'"],
    ["locale quoting", `claude $"hi"`],
    ["command substitution", "claude --model $(whoami)"],
    ["command substitution in double quotes", `claude --model "$(whoami)"`],
    ["a backtick", "claude --model `whoami`"],
    ["a backtick in double quotes", 'claude --model "`whoami`"'],
    ["process substitution", "claude --mcp-config <(cat a.json)"],
    ["a subshell", "(claude)"],
    ["brace expansion", "claude --add-dir {a,b}"],
    ["a parameter in braces", "claude --add-dir ${HOME}"],
    ["a backslash in single quotes (an escape in fish)", "claude --model 'a\\' --x '"],
  ])("refuses what it can't be sure of: %s", (_name, line) => {
    expect(shellWords(line)).toBeNull();
  });

  it("refuses an unterminated quote or a trailing backslash", () => {
    expect(shellWords(`claude "fix`)).toBeNull();
    expect(shellWords("claude 'fix")).toBeNull();
    expect(shellWords("claude \\")).toBeNull();
  });
});
