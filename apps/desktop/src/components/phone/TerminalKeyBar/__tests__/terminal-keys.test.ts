import { describe, expect, it } from "vitest";
import { ARROW_KEYS, SCROLL_KEYS, arrowBytes } from "../terminal-keys";

const NORMAL = { applicationCursor: false };
const APP = { applicationCursor: true };

const bytesOf = (id: string, modes = NORMAL) => {
  const key = SCROLL_KEYS.find((k) => k.id === id);
  if (!key) throw new Error(`no key ${id}`);
  return key.bytes(modes);
};

describe("terminal keys", () => {
  it("orders the core keys first, then the extras", () => {
    expect(SCROLL_KEYS.map((k) => k.label)).toEqual([
      "Esc", "Tab", "Ctrl", "^C", "|", "~", "/", "-", "Home", "End", "PgUp", "PgDn", "⇧Tab",
    ]);
    expect(ARROW_KEYS).toEqual(["left", "up", "down", "right"]);
  });

  it("types what a hardware keyboard would", () => {
    expect(bytesOf("esc")).toBe("\x1b");
    expect(bytesOf("tab")).toBe("\t");
    expect(bytesOf("ctrl-c")).toBe("\x03");
    expect(bytesOf("pipe")).toBe("|");
    expect(bytesOf("tilde")).toBe("~");
    expect(bytesOf("slash")).toBe("/");
    expect(bytesOf("dash")).toBe("-");
    expect(bytesOf("pgup")).toBe("\x1b[5~");
    expect(bytesOf("pgdn")).toBe("\x1b[6~");
    expect(bytesOf("shift-tab")).toBe("\x1b[Z");
  });

  it("follows the cursor-key mode for arrows, Home and End", () => {
    expect(ARROW_KEYS.map((k) => arrowBytes(k, NORMAL))).toEqual(["\x1b[D", "\x1b[A", "\x1b[B", "\x1b[C"]);
    expect(ARROW_KEYS.map((k) => arrowBytes(k, APP))).toEqual(["\x1bOD", "\x1bOA", "\x1bOB", "\x1bOC"]);
    expect(bytesOf("home")).toBe("\x1b[H");
    expect(bytesOf("end")).toBe("\x1b[F");
    expect(bytesOf("home", APP)).toBe("\x1bOH");
    expect(bytesOf("end", APP)).toBe("\x1bOF");
  });

  it("sends what Ctrl and the key would, with Ctrl armed", () => {
    const CTRL = { applicationCursor: true, ctrl: true };
    expect(arrowBytes("up", CTRL)).toBe("\x1b[1;5A");
    expect(arrowBytes("left", CTRL)).toBe("\x1b[1;5D");
    expect(bytesOf("home", CTRL)).toBe("\x1b[1;5H");
    expect(bytesOf("end", CTRL)).toBe("\x1b[1;5F");
    expect(bytesOf("pgup", CTRL)).toBe("\x1b[5;5~");
    expect(bytesOf("pgdn", CTRL)).toBe("\x1b[6;5~");
    expect(bytesOf("slash", CTRL)).toBe("\x1f");
    expect(bytesOf("dash", CTRL)).toBe("\x1f");
    expect(bytesOf("pipe", CTRL)).toBe("|");
    expect(bytesOf("esc", CTRL)).toBe("\x1b");
    expect(bytesOf("tab", CTRL)).toBe("\t");
  });
});
