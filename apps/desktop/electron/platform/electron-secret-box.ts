/**
 * `SecretBox` over Electron's `safeStorage`. Electron-only: the host server
 * never imports this (see `secret-box.ts`).
 *
 * On Linux `safeStorage` needs a keyring (GNOME Keyring, KWallet) and reports
 * itself unavailable without one. (Chromium would fall back to `basic_text`, a
 * password compiled into it; Electron only uses that after
 * `setUsePlainTextEncryption`, which only the E2E fixtures call.)
 */
import { app, safeStorage } from "electron";

import { SecretBoxUnavailableError, type SecretBox } from "./secret-box";

/**
 * Ask for the Secret Service on desktops Chromium doesn't recognise (Sway, i3
 * and so on), where it would find no keyring even with one running.
 * Call before `ready`; KDE and an explicit `--password-store` keep their own.
 */
export function preferSystemKeyring(env: NodeJS.ProcessEnv = process.env): void {
  if (process.platform !== "linux") return;
  if (app.commandLine.hasSwitch("password-store")) return;
  if (/\bkde\b/i.test(env.XDG_CURRENT_DESKTOP ?? "") || env.KDE_FULL_SESSION) return;
  app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}

/**
 * On Linux a missing keyring is an ordinary state, and a locked one can be
 * back next time, so it must not read as a corrupt file: a store would start
 * over and lose what is in it.
 */
function requireKeyring(): void {
  if (process.platform !== "linux" || safeStorage.isEncryptionAvailable()) return;
  throw new SecretBoxUnavailableError(
    "No system keyring is available, so Manor can't store this safely. " +
      "Install or unlock one, such as GNOME Keyring or KWallet, then restart Manor.",
  );
}

export const electronSecretBox: SecretBox = {
  available: () => safeStorage.isEncryptionAvailable(),
  backend: () => "safeStorage",
  // The payloads are JSON or API-key text, so the string API's UTF-8 is exact.
  encrypt: async (plain) => {
    requireKeyring();
    return safeStorage.encryptString(plain.toString("utf8"));
  },
  decrypt: async (sealed) => {
    requireKeyring();
    return Buffer.from(safeStorage.decryptString(sealed), "utf8");
  },
};
