/**
 * electron-builder's `afterPack` hook: on Linux, let only the owner write.
 *
 * Some Electron releases zip their binaries as 0777 (44.10.1 does), and a
 * build machine's umask can leave files group-writable. A .deb keeps those
 * modes, so root would install a program any local user can replace.
 */
import fs from "node:fs";
import path from "node:path";

function dropSharedWrite(file) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) return;
  fs.chmodSync(file, stat.mode & 0o7755);
  if (!stat.isDirectory()) return;
  for (const name of fs.readdirSync(file)) dropSharedWrite(path.join(file, name));
}

export default async function afterPack(context) {
  if (context.electronPlatformName === "linux") dropSharedWrite(context.appOutDir);
}
