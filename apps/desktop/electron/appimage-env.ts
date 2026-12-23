/**
 * Undo what an AppImage's launcher does to the environment.
 *
 * The launcher (AppRun) puts the image's mount, `/tmp/.mount_<random>`, at the
 * front of `PATH`, `LD_LIBRARY_PATH` and `XDG_DATA_DIRS`, and sets a few
 * variables of its own. Everything Manor starts inherits those: a pane's
 * programs would load the image's libraries, and the paths go dead with the
 * mount. Chromium has loaded what it needs by the time JavaScript runs, so
 * dropping them from our own environment is safe.
 *
 * Electron-free: the daemon's transport imports it.
 */

/** Set by the AppImage runtime or AppRun; no program of the user's wants them. */
const LAUNCHER_VARS = ["APPDIR", "ARGV0", "OWD"];

/** Path lists AppRun prepends its mount to. */
const PATH_LISTS = ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"];

/**
 * The image's path. electron-updater replaces the file it names, so it stays
 * in the main process and is dropped from what the daemon inherits.
 */
export const APPIMAGE_ENV = "APPIMAGE";

/** Remove the launcher's additions from `env`, in place. A no-op outside an AppImage. */
export function scrubAppImageEnv(env: NodeJS.ProcessEnv = process.env): void {
  const mount = env.APPDIR;
  if (!env[APPIMAGE_ENV] || !mount) return;

  const inMount = (entry: string) => entry === mount || entry.startsWith(`${mount}/`);
  for (const name of PATH_LISTS) {
    const value = env[name];
    if (value === undefined) continue;
    const kept = value.split(":").filter((entry) => entry && !inMount(entry));
    if (kept.length) env[name] = kept.join(":");
    else delete env[name];
  }
  for (const name of LAUNCHER_VARS) delete env[name];
}
