/**
 * Main-side interrupt-key map, keyed by `agentKind`. Standalone module (no
 * `src/` import) so it respects the electron tsconfig boundary. Used by
 * `send_to_session`'s pty write to gracefully end a harness's current turn
 * before injecting a new prompt.
 */
export function interruptSequenceFor(agentKind: string, custom?: string): string {
  switch (agentKind) {
    case "claude":
    case "gemini":
    case "copilot":
      return "\x1b";
    // One Esc only arms crush's cancel; Ctrl-C opens its quit dialog.
    case "crush":
      return "\x1b\x1b";
    case "codex":
    case "opencode":
    case "pi":
      return "\x03";
    case "custom":
      return custom && custom.length > 0 ? custom : "\x03";
    default:
      return "\x03";
  }
}
