import { useRef, type MouseEvent, type PointerEvent } from "react";
import { useMountEffect } from "../../hooks/useMountEffect";
import { AXIS_SLOP_PX } from "./useDrawerSwipe";

const HOLD_MS = 500;

/**
 * Hold a finger still on an element to run `onHold`. Moving as far as a swipe
 * or a scroll needs to start cancels it, so those keep the gesture. Once held,
 * the rest of the touch does nothing: no click on release, and no swipe or
 * pull for whatever listens above. A mouse's right click and the context-menu
 * key run it too; iOS sends no `contextmenu` for a touch, hence the timer.
 */
export function useLongPress(onHold: () => void) {
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);

  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useMountEffect(() => cancel);

  /** The finger on `el` has held: the rest of its touch is spent. */
  const hold = (el: HTMLElement) => {
    cancel();
    held.current = true;
    swallowTouch(el);
    onHold();
  };
  const release = () => {
    cancel();
    held.current = false;
  };

  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      release();
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      const el = e.currentTarget;
      const timer = window.setTimeout(() => hold(el), HOLD_MS);
      press.current = { x: e.clientX, y: e.clientY, timer };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p) return;
      const moved = Math.max(Math.abs(e.clientX - p.x), Math.abs(e.clientY - p.y));
      if (moved >= AXIS_SLOP_PX) cancel();
    },
    onPointerUp: release,
    onPointerCancel: release,
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      e.preventDefault();
      // Android sends one for a held touch, before or after the timer
      // depending on the system's own long-press delay.
      if (held.current) return;
      if (press.current) hold(e.currentTarget);
      else onHold();
    },
  };
}

/**
 * Eat the rest of the touch on `el`. Native listeners, because the drawer's
 * pull-to-refresh is one (`usePullToRefresh`) and would see the move before
 * React does.
 */
function swallowTouch(el: HTMLElement): void {
  const onMove = (e: TouchEvent) => {
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
  };
  const onEnd = (e: TouchEvent) => {
    // No click follows a cancelled touchend.
    if (e.cancelable) e.preventDefault();
    el.removeEventListener("touchmove", onMove);
    el.removeEventListener("touchend", onEnd);
    el.removeEventListener("touchcancel", onEnd);
  };
  el.addEventListener("touchmove", onMove, { passive: false });
  el.addEventListener("touchend", onEnd, { passive: false });
  el.addEventListener("touchcancel", onEnd);
}
