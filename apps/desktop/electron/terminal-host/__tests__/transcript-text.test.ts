/**
 * What `read_session` reads from a live pane: the headless serializer's ANSI,
 * stripped (`transcriptText`), then optionally trimmed (`trimText`). Run
 * against a real `@xterm/headless` terminal, because what these pin down is
 * the serializer's behaviour.
 */

import { describe, it, expect } from "vitest";
import "../xterm-env-polyfill";
import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { transcriptText, trimText } from "../pane-facts";

async function read(data: string, cols = 10): Promise<string> {
  const term = new Terminal({ cols, rows: 5, allowProposedApi: true, scrollback: 100 });
  const serializer = new SerializeAddon();
  term.loadAddon(serializer);
  await new Promise<void>((resolve) => term.write(data, resolve));
  return transcriptText(serializer.serialize());
}

describe("a live pane's text", () => {
  // Why read_session's `unwrap` does nothing: the serializer already writes a
  // soft-wrapped row without the line break, on screen and in scrollback.
  it("comes back with soft-wrapped rows joined", async () => {
    const long = `LONG:${"0".repeat(30)}:END`;
    expect(await read(`${long}\r\nnext\r\n`)).toBe(`${long}\r\nnext\r\n`);
    expect((await read(`${long}\r\n${"n\r\n".repeat(12)}`)).split("\r\n")[0]).toBe(long);
    expect((await read("ab日本語x\r\n", 5)).split("\r\n")[0]).toBe("ab日本語x");
  });

  it("keeps a padded line's spaces until trimmed", async () => {
    const text = await read("PAD      \r\n$ ");
    expect(text).toBe("PAD      \r\n$ ");
    expect(trimText(text)).toBe("PAD\n$");
  });

  it("keeps rows painted with a background below the last line until trimmed", async () => {
    const text = await read("TOP\r\n\x1b[44m\x1b[2K\r\n\x1b[2K\r\n\x1b[2K\x1b[0m");
    expect(text).toBe("TOP\r\n\r\n\r\n\r\n");
    expect(trimText(text)).toBe("TOP");
  });
});

describe("trimText", () => {
  it("drops trailing spaces and the blank lines at the end", () => {
    expect(trimText("a  \n  b \t\n\n   \n\n")).toBe("a\n  b");
  });

  it("keeps blank lines between content", () => {
    expect(trimText("a\n\n\nb\n")).toBe("a\n\n\nb");
  });

  it("is empty for an empty screen", () => {
    expect(trimText("\n\n   \n")).toBe("");
  });
});
