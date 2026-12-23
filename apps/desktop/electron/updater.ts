/**
 * The auto-updater, and the six things it tells the renderer.
 *
 * `updater` stays native for its *invokes* — `checkForUpdates` and
 * `quitAndInstall` are Electron's, and no browser can run them (they can
 * never leave the preload). Its pushes are not native in the same
 * way: they are facts about this machine, and every renderer attached to it
 * wants them, so they go out as `updater.*` bridge events rather than into
 * one window's `webContents`. A second desktop window used to learn nothing
 * about a download already in progress.
 */

import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import type { AppUpdater, UpdateInfo, ProgressInfo } from "electron-updater";
import { cjsExports, lazy } from "./lib/lazy";
import { publishRendererBroadcast } from "./renderer-broadcast";
import type { EventArgs, EventOf } from "./bridge/events";

// Track whether the last checkForUpdates() call was triggered manually by the user.
// Set to true in the exported checkForUpdates() (called via IPC from renderer).
// Latched into lastCheckedManual in "checking-for-update" and then reset to false,
// so downstream events (update-not-available, error) carry the correct flag for the
// check cycle that triggered them.
let lastTriggerWasManual = false;
let lastCheckedManual = false;

/**
 * One `updater.<event>` frame. The event names are the preload's, minus the
 * `on` — `onDownloadProgress` hears `downloadProgress`.
 */
function send<E extends EventOf<"updater">>(
  event: E,
  ...args: EventArgs<"updater", E>
): void {
  publishRendererBroadcast("updater", event, ...args);
}

/**
 * Installed from a .deb. electron-builder names the package format in this
 * file, which is also how electron-updater picks its updater.
 */
function isDebInstall(): boolean {
  try {
    const file = path.join(process.resourcesPath, "package-type");
    return fs.readFileSync(file, "utf-8").trim() === "deb";
  } catch {
    return false;
  }
}

/**
 * Loads electron-updater on first use (keeps it out of the startup path) and
 * wires its event listeners exactly once.
 */
const loadUpdater = lazy(async (): Promise<AppUpdater> => {
  const { autoUpdater } = cjsExports(
    await import("electron-updater"),
    "autoUpdater",
  );

  autoUpdater.autoDownload = true;
  // Installing a .deb asks for a password: only ever on "Restart now".
  autoUpdater.autoInstallOnAppQuit = !isDebInstall();

  autoUpdater.on("checking-for-update", () => {
    lastCheckedManual = lastTriggerWasManual;
    lastTriggerWasManual = false; // reset for next check cycle
    send("checking", { manual: lastCheckedManual });
  });

  autoUpdater.on("update-not-available", (info: UpdateInfo) => {
    send("updateNotAvailable", {
      version: info.version,
      manual: lastCheckedManual,
    });
  });

  autoUpdater.on("update-available", (info: UpdateInfo) => {
    send("updateAvailable", info);
  });

  autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
    send("updateDownloaded", info);
  });

  autoUpdater.on("error", (err: Error) => {
    send("error", {
      message: err.message,
      manual: lastCheckedManual,
    });
  });

  autoUpdater.on("download-progress", (progress: ProgressInfo) => {
    send("downloadProgress", {
      percent: progress.percent,
      bytesPerSecond: progress.bytesPerSecond,
      transferred: progress.transferred,
      total: progress.total,
    });
  });

  return autoUpdater;
});

async function backgroundCheck(): Promise<void> {
  try {
    const updater = await loadUpdater();
    await updater.checkForUpdates();
  } catch {
    // In dev mode or without code signing, this will fail silently
  }
}

export function initAutoUpdater(): void {
  // Skip updater entirely in dev — prevents swallowed-error noise
  if (!app.isPackaged) return;

  setTimeout(() => {
    void backgroundCheck();
  }, 5000);

  // Recheck every 4 hours for the lifetime of the app
  setInterval(() => {
    void backgroundCheck();
  }, 4 * 60 * 60 * 1000);
}

/**
 * Fire-and-forget, like the check it replaced: the outcome reaches the renderer
 * through the `updater:*` events, not through the caller.
 */
export function checkForUpdates(): void {
  lastTriggerWasManual = true;
  void runUpdater((updater) => updater.checkForUpdates());
}

/**
 * Who asked for an install: `interactive` when the user at the desk did (the
 * update toast); not when it came over HTTP (MCP, the phone), with nobody
 * at the desk to answer a prompt.
 */
export type InstallRequest = { interactive: boolean };

let beforeInstall: ((request: InstallRequest) => Promise<boolean>) | null = null;

/**
 * Work to finish before an install quits the app (the shell's shutdown, which
 * holds the first `before-quit`). Run first so the install's own quit is not
 * held and cannot lose its relaunch. Resolving false (unsaved edits, and the
 * user chose Cancel, or nobody was there to ask) installs nothing.
 */
export function setBeforeInstallHook(
  hook: (request: InstallRequest) => Promise<boolean>,
): void {
  beforeInstall = hook;
}

/**
 * Why an install nobody at the desk asked for must not go ahead, or null when
 * it may: a .deb's stops at a password prompt with nobody to answer it, after
 * the app's services are down.
 */
export function unattendedInstallRefusal(): string | null {
  return isDebInstall()
    ? "Installing this update needs a password at the desktop. Choose Restart now there."
    : null;
}

export function quitAndInstall(request: InstallRequest): void {
  if (!request.interactive && unattendedInstallRefusal()) return;
  void runUpdater(async (updater) => {
    if ((await beforeInstall?.(request)) === false) return;
    if (process.platform === "linux") relaunchIfInstallFails(updater);
    // The updater's default, dpkg, takes any failure (a cancelled password
    // prompt too) for missing dependencies and asks again to fix them. apt
    // installs those itself, so it asks once.
    if (isDebInstall()) process.env.ELECTRON_BUILDER_LINUX_PACKAGE_MANAGER ??= "apt";
    updater.quitAndInstall();
  });
}

/**
 * On Linux an install can fail after `beforeInstall` has shut the app's
 * services down: the user cancels the .deb's password prompt, or the AppImage
 * is in a folder they can't write to. The updater then reports an error and
 * leaves the app running with nothing behind it, so start afresh. The update
 * is still downloaded, and is offered again.
 */
function relaunchIfInstallFails(updater: AppUpdater): void {
  updater.once("error", (err: Error) => {
    console.error("[updater] install failed, reopening:", err);
    // A .deb's Manor started from inside another AppImage inherits its APPIMAGE.
    const appImage = isDebInstall() ? undefined : process.env.APPIMAGE;
    app.relaunch(appImage ? { execPath: appImage } : undefined);
    app.quit();
  });
}

async function runUpdater(
  action: (updater: AppUpdater) => unknown,
): Promise<void> {
  try {
    await action(await loadUpdater());
  } catch (err) {
    console.error("[updater]", err);
  }
}
