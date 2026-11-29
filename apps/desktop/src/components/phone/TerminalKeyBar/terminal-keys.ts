/**
 * The keys on the phone's terminal key bar, and the bytes each one types.
 *
 * A phone's soft keyboard has no Esc, Tab, Ctrl or arrow keys, so the bar
 * carries them. The bytes are what a hardware keyboard would send through
 * xterm, so a TUI can't tell the two apart: the arrows and Home/End follow
 * the program's cursor-key mode (DECCKM), which `vim`, `less` and most
 * full-screen TUIs switch on. With the bar's one-shot Ctrl armed, a key
 * sends what Ctrl and that key would (`ctrl-latch.ts`).
 */

import { ctrlOf } from "../../../terminal/ctrl-latch";

/** The terminal modes a key's bytes depend on. */
export interface KeyModes {
  /** DECCKM: arrows send `ESC O A` instead of `ESC [ A`. */
  applicationCursor: boolean;
  /** The bar's Ctrl is armed for this key. */
  ctrl?: boolean;
}

/** xterm's modifier parameter for Ctrl, as in `ESC [ 1 ; 5 A`. */
const CTRL_PARAM = "5";

export type ArrowKey = "left" | "up" | "down" | "right";

const ARROW_FINAL: Record<ArrowKey, string> = { up: "A", down: "B", right: "C", left: "D" };

/** The bytes for an arrow key. */
export function arrowBytes(key: ArrowKey, modes: KeyModes): string {
  return cursor(ARROW_FINAL[key])(modes);
}

export interface BarKey {
  id: string;
  /** What the key shows. */
  label: string;
  /** What a screen reader says. */
  aria: string;
  bytes: (modes: KeyModes) => string;
}

/** A key Ctrl changes nothing about. */
const fixed = (bytes: string) => () => bytes;
/** A character, which Ctrl turns into its control key where it has one. */
const char = (ch: string) => (modes: KeyModes) => (modes.ctrl ? ctrlOf(ch) : ch);
/** A cursor key: follows DECCKM, and with Ctrl, `ESC [ 1 ; 5 <final>`. */
const cursor = (final: string) => (modes: KeyModes) =>
  modes.ctrl ? `\x1b[1;${CTRL_PARAM}${final}` : (modes.applicationCursor ? "\x1bO" : "\x1b[") + final;
/** A `CSI n ~` key, and with Ctrl, `CSI n ; 5 ~`. */
const tilde = (n: string) => (modes: KeyModes) =>
  modes.ctrl ? `\x1b[${n};${CTRL_PARAM}~` : `\x1b[${n}~`;

/** The Ctrl key: not typed, it arms the one-shot Ctrl. */
export const CTRL_KEY_ID = "ctrl";

/** The keys that scroll, in order: the core keys, then the extras. */
export const SCROLL_KEYS: readonly BarKey[] = [
  { id: "esc", label: "Esc", aria: "Escape", bytes: fixed("\x1b") },
  { id: "tab", label: "Tab", aria: "Tab", bytes: fixed("\t") },
  { id: CTRL_KEY_ID, label: "Ctrl", aria: "Control", bytes: fixed("") },
  { id: "ctrl-c", label: "^C", aria: "Control C", bytes: fixed("\x03") },
  { id: "pipe", label: "|", aria: "Pipe", bytes: char("|") },
  { id: "tilde", label: "~", aria: "Tilde", bytes: char("~") },
  { id: "slash", label: "/", aria: "Slash", bytes: char("/") },
  { id: "dash", label: "-", aria: "Dash", bytes: char("-") },
  { id: "home", label: "Home", aria: "Home", bytes: cursor("H") },
  { id: "end", label: "End", aria: "End", bytes: cursor("F") },
  { id: "pgup", label: "PgUp", aria: "Page up", bytes: tilde("5") },
  { id: "pgdn", label: "PgDn", aria: "Page down", bytes: tilde("6") },
  { id: "shift-tab", label: "⇧Tab", aria: "Shift Tab", bytes: fixed("\x1b[Z") },
];

/** The arrows, pinned at the bar's end, left to right. */
export const ARROW_KEYS: readonly ArrowKey[] = ["left", "up", "down", "right"];
