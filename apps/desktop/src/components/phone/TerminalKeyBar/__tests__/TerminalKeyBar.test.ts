// @vitest-environment jsdom
/**
 * The bar types through `term.input`, keeps focus where it is, repeats a held
 * arrow, and remembers being folded.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

import { REPEAT_DELAY_MS, REPEAT_MS, TerminalKeyBar } from "../TerminalKeyBar";

function fakeTerm(applicationCursor = false) {
  const input = vi.fn();
  const term = { input, modes: { applicationCursorKeysMode: applicationCursor } } as unknown as Terminal;
  return { term, input };
}

let host: HTMLDivElement;
let root: Root;

function render(term: Terminal, bottom = 500) {
  act(() => root.render(createElement(TerminalKeyBar, { term, bottom })));
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function pointer(el: Element, type: string) {
  // jsdom has no PointerEvent; React's synthetic pointer events listen for the names.
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("TerminalKeyBar", () => {
  it("sits on the keyboard's top edge, outside the shell", () => {
    const { term } = fakeTerm();
    render(term, 500);
    const bar = q("terminal-key-bar")!;
    expect(bar.parentElement).toBe(document.body);
    // 42px pill, 6px above the keyboard.
    expect(bar.style.top).toBe("452px");
  });

  it("types a key's bytes into the terminal", () => {
    const { term, input } = fakeTerm();
    render(term);
    act(() => q("terminal-key-esc")!.click());
    act(() => q("terminal-key-ctrl-c")!.click());
    act(() => q("terminal-key-shift-tab")!.click());
    expect(input.mock.calls).toEqual([["\x1b", true], ["\x03", true], ["\x1b[Z", true]]);
  });

  it("keeps focus on the terminal when a key is pressed", () => {
    const { term } = fakeTerm();
    render(term);
    expect(pointer(q("terminal-key-tab")!, "pointerdown").defaultPrevented).toBe(true);
    expect(pointer(q("terminal-key-up")!, "pointerdown").defaultPrevented).toBe(true);
    expect(pointer(q("terminal-key-fold")!, "pointerdown").defaultPrevented).toBe(true);
  });

  it("repeats a held arrow until it is released", () => {
    vi.useFakeTimers();
    const { term, input } = fakeTerm(true);
    render(term);
    const up = q("terminal-key-up")!;
    pointer(up, "pointerdown");
    expect(input).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenLastCalledWith("\x1bOA", true);
    act(() => vi.advanceTimersByTime(REPEAT_DELAY_MS + 3 * REPEAT_MS));
    expect(input).toHaveBeenCalledTimes(5);
    pointer(up, "pointerup");
    act(() => vi.advanceTimersByTime(1000));
    expect(input).toHaveBeenCalledTimes(5);
    // The click after a press doesn't type it twice.
    act(() => up.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    expect(input).toHaveBeenCalledTimes(5);
  });

  it("stops repeating when the finger slides off", () => {
    vi.useFakeTimers();
    const { term, input } = fakeTerm();
    render(term);
    const left = q("terminal-key-left")!;
    pointer(left, "pointerdown");
    pointer(left, "pointerout");
    act(() => vi.advanceTimersByTime(1000));
    expect(input).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenLastCalledWith("\x1b[D", true);
  });

  it("types an arrow pressed from a hardware keyboard", () => {
    const { term, input } = fakeTerm();
    render(term);
    act(() => q("terminal-key-right")!.click());
    expect(input).toHaveBeenCalledWith("\x1b[C", true);
  });

  it("folds to the one button and remembers it", () => {
    const { term } = fakeTerm();
    render(term);
    act(() => q("terminal-key-fold")!.click());
    expect(q("terminal-key-bar")!.dataset.folded).toBe("true");
    expect(q("terminal-key-esc")).toBeNull();
    expect(q("terminal-key-up")).toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    render(term);
    expect(q("terminal-key-bar")!.dataset.folded).toBe("true");

    act(() => q("terminal-key-fold")!.click());
    expect(q("terminal-key-bar")!.dataset.folded).toBeUndefined();
    expect(q("terminal-key-esc")).not.toBeNull();
  });
});
