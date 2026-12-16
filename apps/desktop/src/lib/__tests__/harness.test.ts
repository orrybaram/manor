import { describe, expect, it } from "vitest";
import { adapterForKind } from "../harness";

describe("adapterForKind interrupt keys", () => {
  it("gives crush two separate Escs, so they aren't read as Alt+Esc", () => {
    expect(adapterForKind("crush").interruptKeys()).toEqual(["\x1b", "\x1b"]);
  });

  it("gives gemini, copilot, agy and claude one Esc, and the rest Ctrl-C", () => {
    for (const kind of ["gemini", "copilot", "agy", "claude"]) {
      expect(adapterForKind(kind).interruptKeys()).toEqual(["\x1b"]);
    }
    for (const kind of ["codex", "pi", "opencode", "unknown"]) {
      expect(adapterForKind(kind).interruptKeys()).toEqual(["\x03"]);
    }
  });
});
