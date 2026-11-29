import ArrowDown from "lucide-react/dist/esm/icons/arrow-down";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right";
import ArrowUp from "lucide-react/dist/esm/icons/arrow-up";
import KeyboardIcon from "lucide-react/dist/esm/icons/keyboard";
import type { Terminal } from "@xterm/xterm";
import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMountEffect } from "../../../hooks/useMountEffect";
import { NO_DRAWER_SWIPE_ATTR } from "../useDrawerSwipe";
import { isCtrlArmed, setCtrlArmed, subscribeCtrl } from "../../../terminal/ctrl-latch";
import { ARROW_KEYS, CTRL_KEY_ID, SCROLL_KEYS, arrowBytes, type ArrowKey, type KeyModes } from "./terminal-keys";
import styles from "./TerminalKeyBar.module.css";

/** The pill's height. */
const PILL_PX = 42;
/** Between the pill and the keyboard's top edge. */
const GAP_PX = 6;
/** How far above the keyboard the bar's area reaches: the pill, its gap
 *  below, and as much again above, so the cursor's row isn't flush with it. */
export const KEY_BAR_RESERVE_PX = PILL_PX + 2 * GAP_PX;

/** A held arrow repeats after this long, then every `REPEAT_MS`. */
export const REPEAT_DELAY_MS = 400;
export const REPEAT_MS = 60;

const FOLDED_KEY = "manor:terminal-key-bar:folded";

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === "true";
  } catch {
    return false;
  }
}

function writeFolded(folded: boolean): void {
  try {
    localStorage.setItem(FOLDED_KEY, String(folded));
  } catch {
    // Not remembered: the bar still folds for now.
  }
}

/** Which ends of the scrolling keys have more keys past them. */
function moreOf(el: HTMLElement): string | undefined {
  const more = [
    el.scrollLeft > 1 ? "start" : "",
    el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? "end" : "",
  ].filter(Boolean);
  return more.length > 0 ? more.join(" ") : undefined;
}

const ARROW_ICON: Record<ArrowKey, ReactNode> = {
  left: <ArrowLeft size={18} />,
  up: <ArrowUp size={18} />,
  down: <ArrowDown size={18} />,
  right: <ArrowRight size={18} />,
};

const ARROW_LABEL: Record<ArrowKey, string> = {
  left: "Left",
  up: "Up",
  down: "Down",
  right: "Right",
};

/**
 * A tap keeps focus where it was. Focusing the button would blur the
 * terminal and drop the soft keyboard, which would take the bar with it.
 * Both the pointer and the mouse event it is followed by are cancelled, as
 * a browser may move focus on either. The click still fires.
 */
const keepFocus = (e: React.SyntheticEvent) => e.preventDefault();

type TerminalKeyBarProps = {
  term: Terminal;
  /** The visual viewport's bottom (the keyboard's top edge), in layout px. */
  bottom: number;
};

/**
 * The keys a phone's soft keyboard lacks, floating on top of it while a
 * terminal has the keyboard (`KeyboardLift` decides when). Each key types
 * through `term.input`, the same path as the soft keyboard's own keys, so
 * held output is caught up first and the pane's PTY gets ordinary bytes.
 *
 * Ctrl is one-shot: armed, it applies to the next key, from the bar or the
 * soft keyboard (`ctrl-latch.ts`), and lets go. It also lets go when the bar
 * goes, so a Ctrl armed and forgotten never lands on later typing.
 */
export function TerminalKeyBar(props: TerminalKeyBarProps) {
  const { term, bottom } = props;
  const [folded, setFolded] = useState(readFolded);
  const [more, setMore] = useState<string | undefined>("end");
  // Measured when it mounts and whenever its width changes (a rotation).
  const measure = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    setMore(moreOf(el));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setMore(moreOf(el)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const ctrl = useSyncExternalStore(subscribeCtrl, isCtrlArmed);
  useMountEffect(() => () => setCtrlArmed(false));

  /** The modes for the key being pressed, taking an armed Ctrl with it. */
  const takeModes = (): KeyModes => {
    const armed = isCtrlArmed();
    // Released before typing, so `onData` doesn't apply it a second time.
    setCtrlArmed(false);
    return { applicationCursor: term.modes.applicationCursorKeysMode, ctrl: armed };
  };
  const type = (bytes: string) => term.input(bytes, true);

  const toggleFold = () => {
    const next = !folded;
    setFolded(next);
    writeFolded(next);
    setCtrlArmed(false);
  };

  return createPortal(
    <div
      className={`${styles.bar} ${folded ? styles.folded : ""}`}
      style={{ top: bottom - GAP_PX - PILL_PX }}
      data-testid="terminal-key-bar"
      data-folded={folded || undefined}
      // Its keys scroll sideways; a swipe on them is never the drawer's.
      {...{ [NO_DRAWER_SWIPE_ATTR]: "" }}
    >
      <div className={styles.pill} role="toolbar" aria-label="Terminal keys">
        {!folded && (
          <>
            <div
              ref={measure}
              className={styles.scroll}
              data-testid="terminal-key-bar-scroll"
              data-more={more}
              onScroll={(e) => setMore(moreOf(e.currentTarget))}
            >
              {SCROLL_KEYS.map((key) =>
                key.id === CTRL_KEY_ID ? (
                  <button
                    key={key.id}
                    type="button"
                    className={styles.key}
                    aria-label={key.aria}
                    aria-pressed={ctrl}
                    data-testid={`terminal-key-${key.id}`}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => setCtrlArmed(!ctrl)}
                  >
                    {key.label}
                  </button>
                ) : (
                  <button
                    key={key.id}
                    type="button"
                    className={styles.key}
                    aria-label={key.aria}
                    data-testid={`terminal-key-${key.id}`}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => type(key.bytes(takeModes()))}
                  >
                    {key.label}
                  </button>
                ),
              )}
            </div>
            <span className={styles.divider} aria-hidden="true" />
            <div className={styles.arrows}>
              {ARROW_KEYS.map((key) => (
                <ArrowButton
                  key={key}
                  arrow={key}
                  begin={() => {
                    const bytes = arrowBytes(key, takeModes());
                    return () => type(bytes);
                  }}
                />
              ))}
            </div>
          </>
        )}
        <button
          type="button"
          className={`${styles.key} ${styles.fold}`}
          aria-label={folded ? "Show terminal keys" : "Hide terminal keys"}
          aria-expanded={!folded}
          data-testid="terminal-key-fold"
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          onClick={toggleFold}
        >
          <KeyboardIcon size={18} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * An arrow types once when pressed and, held, repeats like a hardware key
 * until the finger lifts or slides off. `begin` is called once per press and
 * returns what each repeat types, so a Ctrl taken by the press holds for
 * the whole of it.
 */
function ArrowButton(props: { arrow: ArrowKey; begin: () => () => void }) {
  const { arrow, begin } = props;
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const stop = () => {
    clear();
    setPressed(false);
  };

  useMountEffect(() => clear);

  const start = (e: React.PointerEvent) => {
    keepFocus(e);
    if (e.button !== 0) return;
    // A touch is captured by the element it started on, so it would never
    // leave it; released, sliding off the arrow stops the repeat.
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    stop();
    setPressed(true);
    const press = begin();
    press();
    const repeat = () => {
      press();
      timer.current = setTimeout(repeat, REPEAT_MS);
    };
    timer.current = setTimeout(repeat, REPEAT_DELAY_MS);
  };

  return (
    <button
      type="button"
      className={styles.key}
      aria-label={ARROW_LABEL[arrow]}
      data-testid={`terminal-key-${arrow}`}
      data-pressed={pressed || undefined}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onMouseDown={keepFocus}
      onContextMenu={(e) => e.preventDefault()}
      // A pointer press already typed; a keyboard press (detail 0) types here.
      onClick={(e) => {
        if (e.detail === 0) begin()();
      }}
    >
      {ARROW_ICON[arrow]}
    </button>
  );
}
