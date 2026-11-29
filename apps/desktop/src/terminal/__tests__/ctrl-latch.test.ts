import { afterEach, describe, expect, it, vi } from "vitest";
import { applyCtrl, ctrlOf, isCtrlArmed, setCtrlArmed, subscribeCtrl } from "../ctrl-latch";

afterEach(() => setCtrlArmed(false));

describe("ctrl latch", () => {
  it("passes typing through while unarmed", () => {
    expect(applyCtrl("c")).toBe("c");
    expect(applyCtrl("hello")).toBe("hello");
  });

  it("makes the next character its control key, once", () => {
    setCtrlArmed(true);
    expect(applyCtrl("c")).toBe("\x03");
    expect(isCtrlArmed()).toBe(false);
    expect(applyCtrl("c")).toBe("c");
  });

  it("applies to the first character of a longer chunk only", () => {
    setCtrlArmed(true);
    expect(applyCtrl("dx")).toBe("\x04x");
  });

  it("leaves the terminal's own replies alone and stays armed", () => {
    setCtrlArmed(true);
    // A cursor position report, then a device-attributes reply.
    expect(applyCtrl("\x1b[12;1R")).toBe("\x1b[12;1R");
    expect(applyCtrl("\x1b[?1;2c")).toBe("\x1b[?1;2c");
    expect(isCtrlArmed()).toBe(true);
    expect(applyCtrl("l")).toBe("\x0c");
  });

  it("lets go after a key Ctrl does nothing to", () => {
    setCtrlArmed(true);
    expect(applyCtrl("\r")).toBe("\r");
    expect(isCtrlArmed()).toBe(false);
  });

  it("maps keys as a hardware keyboard does", () => {
    expect(ctrlOf("a")).toBe("\x01");
    expect(ctrlOf("C")).toBe("\x03");
    expect(ctrlOf("z")).toBe("\x1a");
    expect(ctrlOf("[")).toBe("\x1b");
    expect(ctrlOf("\\")).toBe("\x1c");
    expect(ctrlOf("]")).toBe("\x1d");
    expect(ctrlOf(" ")).toBe("\x00");
    expect(ctrlOf("_")).toBe("\x1f");
    expect(ctrlOf("?")).toBe("\x7f");
    expect(ctrlOf("|")).toBe("|");
    expect(ctrlOf("é")).toBe("é");
  });

  it("tells subscribers when it arms and lets go", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCtrl(listener);
    setCtrlArmed(true);
    setCtrlArmed(true);
    applyCtrl("c");
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    setCtrlArmed(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
