import { describe, expect, it } from "vitest";
import {
  displayArgv,
  isTrusted,
  normalizeProgramName,
  parseTrustedList,
  resumeDecision,
  withTrusted,
  withoutTrusted,
  type TrustedProgram,
} from "./program-resume";

const nvimOffer = { argv: ["nvim", "-S", "/home/u/x.vim"], cwd: "/home/u/src" };
const trusted: TrustedProgram[] = [{ name: "nvim", addedFrom: "prompt" }];

describe("resumeDecision", () => {
  it("runs a trusted program without asking", () => {
    expect(resumeDecision({ offer: nvimOffer, trusted, agentPane: false })).toBe("auto");
  });

  it("matches the basename of an absolute program", () => {
    const offer = { argv: ["/opt/homebrew/bin/nvim"], cwd: null };
    expect(resumeDecision({ offer, trusted, agentPane: false })).toBe("auto");
  });

  it("asks for anything else", () => {
    expect(resumeDecision({ offer: nvimOffer, trusted: [], agentPane: false })).toBe("ask");
    const htop = { argv: ["htop"], cwd: null };
    expect(resumeDecision({ offer: htop, trusted, agentPane: false })).toBe("ask");
  });

  it("does nothing without an offer (none, or its directory is gone)", () => {
    expect(resumeDecision({ offer: null, trusted, agentPane: false })).toBe("none");
  });

  it("ignores an agent pane's record: Manor resumes the agent itself", () => {
    expect(resumeDecision({ offer: nvimOffer, trusted, agentPane: true })).toBe("none");
  });
});

describe("the trusted list", () => {
  it("adds a program once, by its basename", () => {
    const one = withTrusted([], " /usr/bin/htop ", "settings");
    expect(one).toEqual([{ name: "htop", addedFrom: "settings" }]);
    expect(withTrusted(one, "htop", "prompt")).toEqual(one);
    expect(withoutTrusted(one, "htop")).toEqual([]);
  });

  it("refuses names that can't be a program", () => {
    for (const bad of ["", "  ", "a b", "-rf", "..", "x\ny"]) {
      expect(normalizeProgramName(bad)).toBeNull();
      expect(withTrusted([], bad, "settings")).toEqual([]);
    }
  });

  it("never trusts by a partial name", () => {
    expect(isTrusted(trusted, ["nvim-qt"])).toBe(false);
    expect(isTrusted(trusted, [])).toBe(false);
  });

  it("parses only a well-formed list", () => {
    expect(parseTrustedList(trusted)).toEqual(trusted);
    expect(parseTrustedList("nvim")).toBeNull();
    expect(parseTrustedList([{ name: "nvim" }])).toBeNull();
    expect(parseTrustedList([{ name: "a b", addedFrom: "settings" }])).toBeNull();
    expect(parseTrustedList([...trusted, ...trusted])).toBeNull();
  });
});

describe("displayArgv", () => {
  it("shows plain arguments as they are and quotes the rest", () => {
    expect(displayArgv(["nvim", "-S", "/a/b.vim"])).toBe("nvim -S /a/b.vim");
    expect(displayArgv(["echo", "a b", "", "it's", "$(x)"])).toBe(
      `echo 'a b' '' 'it'\\''s' '$(x)'`,
    );
  });

  it("escapes characters that could reorder or hide text", () => {
    expect(displayArgv(["cat", "evil‮txt.sh"])).toBe(`cat 'evil\\u{202e}txt.sh'`);
    expect(displayArgv(["a​b"])).toBe(`'a\\u{200b}b'`);
  });
});
