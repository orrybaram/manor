// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLongPress } from "../useLongPress";

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let container: HTMLDivElement;
let root: Root;
const onHold = vi.fn();

function Row() {
  return createElement("button", useLongPress(onHold));
}

function pointer(type: string, at: { x?: number; pointerType?: string } = {}): void {
  const e = new MouseEvent(type, { bubbles: true, clientX: at.x ?? 0, clientY: 0 });
  Object.defineProperties(e, {
    pointerType: { value: at.pointerType ?? "touch" },
    isPrimary: { value: true },
  });
  act(() => void container.querySelector("button")!.dispatchEvent(e));
}

function send(type: string): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  act(() => void container.querySelector("button")!.dispatchEvent(e));
  return e;
}

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  onHold.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(createElement(Row)));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("useLongPress", () => {
  it("runs once for a still finger, ignoring the contextmenu Android adds", () => {
    pointer("pointerdown");
    pointer("pointermove", { x: 4 });
    wait(499);
    expect(onHold).not.toHaveBeenCalled();
    wait(1);
    expect(send("contextmenu").defaultPrevented).toBe(true);
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it.each(["pointerup", "pointercancel"])("does nothing after %s", (type) => {
    pointer("pointerdown");
    wait(200);
    pointer(type);
    wait(1000);
    expect(onHold).not.toHaveBeenCalled();
  });

  it("leaves a moving finger to the swipe or scroll", () => {
    pointer("pointerdown");
    pointer("pointermove", { x: 8 });
    wait(1000);
    expect(onHold).not.toHaveBeenCalled();
    expect(send("touchend").defaultPrevented).toBe(false);
  });

  it("eats the rest of a held touch, and only that touch", () => {
    const above = vi.fn();
    container.addEventListener("touchmove", above);
    pointer("pointerdown");
    wait(500);
    send("touchmove");
    expect(above).not.toHaveBeenCalled();
    expect(send("touchend").defaultPrevented).toBe(true);

    send("touchmove");
    expect(above).toHaveBeenCalledTimes(1);
    expect(send("touchend").defaultPrevented).toBe(false);
  });

  it("eats the rest of the touch when Android's contextmenu beats the timer", () => {
    pointer("pointerdown");
    wait(400);
    send("contextmenu");
    wait(1000);
    expect(onHold).toHaveBeenCalledTimes(1);
    expect(send("touchend").defaultPrevented).toBe(true);
  });

  it("answers a mouse's right click, not its press", () => {
    pointer("pointerdown", { pointerType: "mouse" });
    wait(1000);
    expect(onHold).not.toHaveBeenCalled();
    send("contextmenu");
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it("drops the hold when the row goes away", () => {
    pointer("pointerdown");
    act(() => root.render(null));
    wait(1000);
    expect(onHold).not.toHaveBeenCalled();
  });
});
