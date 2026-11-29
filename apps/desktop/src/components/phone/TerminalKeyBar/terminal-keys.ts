/**
 * The keys on the phone's terminal key bar, and the bytes each one types.
 *
 * A phone's soft keyboard has no Esc, Tab, Ctrl or arrow keys, so the bar
 * carries them. The bytes are what a hardware keyboard would send through
 * xterm, so a TUI can't tell the two apart: the arrows and Home/End follow
 * the program's cursor-key mode (DECCKM), which `vim`, `less` and most
 * full-screen TUIs switch on.
 */

/** The terminal modes a key's bytes depend on. */
export interface KeyModes {
  /** DECCKM: arrows send `ESC O A` instead of `ESC [ A`. */
  applicationCursor: boolean;
}

export type ArrowKey = "left" | "up" | "down" | "right";

const ARROW_FINAL: Record<ArrowKey, string> = { up: "A", down: "B", right: "C", left: "D" };

/** The bytes for an arrow key. */
export function arrowBytes(key: ArrowKey, modes: KeyModes): string {
  return (modes.applicationCursor ? "\x1bO" : "\x1b[") + ARROW_FINAL[key];
}

export interface BarKey {
  id: string;
  /** What the key shows. */
  label: string;
  /** What a screen reader says. */
  aria: string;
  bytes: (modes: KeyModes) => string;
}

const fixed = (bytes: string) => () => bytes;
const cursor = (final: string) => (modes: KeyModes) =>
  (modes.applicationCursor ? "\x1bO" : "\x1b[") + final;

/** The keys that scroll, in order: the core keys, then the extras. */
export const SCROLL_KEYS: readonly BarKey[] = [
  { id: "esc", label: "Esc", aria: "Escape", bytes: fixed("\x1b") },
  { id: "tab", label: "Tab", aria: "Tab", bytes: fixed("\t") },
  { id: "ctrl-c", label: "^C", aria: "Control C", bytes: fixed("\x03") },
  { id: "pipe", label: "|", aria: "Pipe", bytes: fixed("|") },
  { id: "tilde", label: "~", aria: "Tilde", bytes: fixed("~") },
  { id: "slash", label: "/", aria: "Slash", bytes: fixed("/") },
  { id: "dash", label: "-", aria: "Dash", bytes: fixed("-") },
  { id: "home", label: "Home", aria: "Home", bytes: cursor("H") },
  { id: "end", label: "End", aria: "End", bytes: cursor("F") },
  { id: "pgup", label: "PgUp", aria: "Page up", bytes: fixed("\x1b[5~") },
  { id: "pgdn", label: "PgDn", aria: "Page down", bytes: fixed("\x1b[6~") },
  { id: "shift-tab", label: "⇧Tab", aria: "Shift Tab", bytes: fixed("\x1b[Z") },
];

/** The arrows, pinned at the bar's end, left to right. */
export const ARROW_KEYS: readonly ArrowKey[] = ["left", "up", "down", "right"];
