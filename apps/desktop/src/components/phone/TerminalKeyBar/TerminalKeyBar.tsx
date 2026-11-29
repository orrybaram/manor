import ArrowDown from "lucide-react/dist/esm/icons/arrow-down";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right";
import ArrowUp from "lucide-react/dist/esm/icons/arrow-up";
import KeyboardIcon from "lucide-react/dist/esm/icons/keyboard";
import type { Terminal } from "@xterm/xterm";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMountEffect } from "../../../hooks/useMountEffect";
import { ARROW_KEYS, SCROLL_KEYS, arrowBytes, type ArrowKey, type KeyModes } from "./terminal-keys";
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
 * The click still fires.
 */
const keepFocus = (e: React.PointerEvent) => e.preventDefault();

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
 */
export function TerminalKeyBar(props: TerminalKeyBarProps) {
  const { term, bottom } = props;
  const [folded, setFolded] = useState(readFolded);
  const [more, setMore] = useState<string | undefined>("end");
  const measure = useCallback((el: HTMLElement | null) => {
    if (el) setMore(moreOf(el));
  }, []);

  const modes = (): KeyModes => ({ applicationCursor: term.modes.applicationCursorKeysMode });
  const type = (bytes: string) => term.input(bytes, true);

  const toggleFold = () => {
    const next = !folded;
    setFolded(next);
    writeFolded(next);
  };

  return createPortal(
    <div
      className={`${styles.bar} ${folded ? styles.folded : ""}`}
      style={{ top: bottom - GAP_PX - PILL_PX }}
      data-testid="terminal-key-bar"
      data-folded={folded || undefined}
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
              {SCROLL_KEYS.map((key) => (
                <button
                  key={key.id}
                  type="button"
                  className={styles.key}
                  aria-label={key.aria}
                  data-testid={`terminal-key-${key.id}`}
                  onPointerDown={keepFocus}
                  onClick={() => type(key.bytes(modes()))}
                >
                  {key.label}
                </button>
              ))}
            </div>
            <span className={styles.divider} aria-hidden="true" />
            <div className={styles.arrows}>
              {ARROW_KEYS.map((key) => (
                <ArrowButton key={key} arrow={key} onPress={() => type(arrowBytes(key, modes()))} />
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
 * until the finger lifts or slides off.
 */
function ArrowButton(props: { arrow: ArrowKey; onPress: () => void }) {
  const { arrow, onPress } = props;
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
    stop();
    setPressed(true);
    onPress();
    const repeat = () => {
      onPress();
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
      onContextMenu={(e) => e.preventDefault()}
      // A pointer press already typed; a keyboard press (detail 0) types here.
      onClick={(e) => {
        if (e.detail === 0) onPress();
      }}
    >
      {ARROW_ICON[arrow]}
    </button>
  );
}
