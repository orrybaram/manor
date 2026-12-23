import { describe, expect, it } from "vitest";
import { scrubAppImageEnv } from "./appimage-env";

const MOUNT = "/tmp/.mount_ManorAbc";

describe("scrubAppImageEnv", () => {
  it("drops the launcher's variables and its mount from path lists", () => {
    const env: NodeJS.ProcessEnv = {
      APPIMAGE: "/home/u/Manor-x64.AppImage",
      APPDIR: MOUNT,
      ARGV0: "./Manor-x64.AppImage",
      OWD: "/home/u",
      PATH: `${MOUNT}:${MOUNT}/usr/sbin:/usr/local/bin:/usr/bin`,
      LD_LIBRARY_PATH: `${MOUNT}/usr/lib`,
      GSETTINGS_SCHEMA_DIR: `${MOUNT}/usr/share/glib-2.0/schemas`,
      XDG_DATA_DIRS: `${MOUNT}/usr/share/:/usr/local/share/:/usr/share/`,
      HOME: "/home/u",
    };
    scrubAppImageEnv(env);
    expect(env).toEqual({
      // The updater replaces the file this names.
      APPIMAGE: "/home/u/Manor-x64.AppImage",
      PATH: "/usr/local/bin:/usr/bin",
      XDG_DATA_DIRS: "/usr/local/share/:/usr/share/",
      HOME: "/home/u",
    });
  });

  it("keeps the user's own library path, and a sibling of the mount", () => {
    const env: NodeJS.ProcessEnv = {
      APPIMAGE: "/a.AppImage",
      APPDIR: MOUNT,
      LD_LIBRARY_PATH: `${MOUNT}/usr/lib:/opt/cuda/lib:${MOUNT}2/lib`,
    };
    scrubAppImageEnv(env);
    expect(env.LD_LIBRARY_PATH).toBe(`/opt/cuda/lib:${MOUNT}2/lib`);
  });

  it("leaves the environment alone outside an AppImage", () => {
    const env: NodeJS.ProcessEnv = { APPDIR: "/srv/app", PATH: "/srv/app:/usr/bin" };
    scrubAppImageEnv(env);
    expect(env).toEqual({ APPDIR: "/srv/app", PATH: "/srv/app:/usr/bin" });
  });
});
