/**
 * The one-shot Ctrl a phone's terminal key bar arms: the next key typed on
 * the soft keyboard goes to the pane as its control key (`c` as ^C), and
 * Ctrl lets go.
 *
 * A soft keyboard has no modifier keys, so this can't ride on a keydown's
 * `ctrlKey`; it rewrites what xterm hands `onData` instead
 * (`useTerminalLifecycle`). `onData` also carries the terminal's own replies
 * to queries (cursor reports, device attributes), and every one of those
 * starts with ESC, as does any key a keyboard sends as a sequence; data that
 * starts with ESC passes through and leaves Ctrl armed.
 */

let armed = false;
const listeners = new Set<() => void>();

export function isCtrlArmed(): boolean {
  return armed;
}

export function setCtrlArmed(next: boolean): void {
  if (armed === next) return;
  armed = next;
  for (const listener of listeners) listener();
}

export function subscribeCtrl(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What a hardware keyboard sends for Ctrl and these keys. */
const CTRL_SYMBOLS: Record<string, string> = {
  " ": "\x00",
  "@": "\x00",
  "2": "\x00",
  "[": "\x1b",
  "3": "\x1b",
  "\\": "\x1c",
  "4": "\x1c",
  "]": "\x1d",
  "5": "\x1d",
  "^": "\x1e",
  "6": "\x1e",
  "_": "\x1f",
  "-": "\x1f",
  "/": "\x1f",
  "7": "\x1f",
  "?": "\x7f",
  "8": "\x7f",
};

/** One character as Ctrl and it would type it; a character Ctrl does nothing to, as itself. */
export function ctrlOf(ch: string): string {
  if (/^[a-z]$/i.test(ch)) return String.fromCharCode(ch.toUpperCase().charCodeAt(0) & 0x1f);
  return CTRL_SYMBOLS[ch] ?? ch;
}

/**
 * `data` from `onData`, with an armed Ctrl applied to its first character
 * and released. Unarmed, or data that starts with ESC, comes back as is.
 */
export function applyCtrl(data: string): string {
  if (!armed || data.length === 0 || data[0] === "\x1b") return data;
  setCtrlArmed(false);
  const first = String.fromCodePoint(data.codePointAt(0)!);
  return ctrlOf(first) + data.slice(first.length);
}
