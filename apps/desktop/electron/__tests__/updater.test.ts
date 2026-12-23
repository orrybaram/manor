import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  app: { isPackaged: true, relaunch: vi.fn(), quit: vi.fn() },
  updater: null as unknown as EventEmitter & {
    autoInstallOnAppQuit?: boolean;
    quitAndInstall: ReturnType<typeof vi.fn>;
    checkForUpdates: ReturnType<typeof vi.fn>;
  },
}));
vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("electron-updater", () => ({
  get autoUpdater() {
    return mocks.updater;
  },
}));
vi.mock("../renderer-broadcast", () => ({ publishRendererBroadcast: vi.fn() }));

const realPlatform = process.platform;
let resources: string;

beforeEach(() => {
  vi.resetModules();
  mocks.app.relaunch.mockReset();
  mocks.app.quit.mockReset();
  mocks.updater = Object.assign(new EventEmitter(), {
    quitAndInstall: vi.fn(),
    checkForUpdates: vi.fn(),
  });
  resources = fs.mkdtempSync(path.join(os.tmpdir(), "manor-updater-"));
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
  Object.defineProperty(process, "platform", { value: "linux" });
  vi.stubEnv("APPIMAGE", undefined);
  vi.stubEnv("ELECTRON_BUILDER_LINUX_PACKAGE_MANAGER", undefined);
});

afterEach(() => {
  fs.rmSync(resources, { recursive: true });
  Object.defineProperty(process, "platform", { value: realPlatform });
  vi.unstubAllEnvs();
});

async function load() {
  const mod = await import("../updater");
  mod.checkForUpdates();
  await vi.waitFor(() => expect(mocks.updater.checkForUpdates).toHaveBeenCalled());
  return mod;
}

describe("installing on quit", () => {
  it("is off for a .deb, which would ask for a password", async () => {
    fs.writeFileSync(path.join(resources, "package-type"), "deb");
    await load();
    expect(mocks.updater.autoInstallOnAppQuit).toBe(false);
  });

  it("is on for everything else", async () => {
    await load();
    expect(mocks.updater.autoInstallOnAppQuit).toBe(true);
  });
});

describe("a Linux install that fails", () => {
  it("reopens the app, whose services are already shut down", async () => {
    const { quitAndInstall } = await load();
    mocks.updater.quitAndInstall.mockImplementation(() =>
      mocks.updater.emit("error", new Error("pkexec: dismissed")),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    quitAndInstall({ interactive: true });
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce());
    expect(mocks.app.relaunch).toHaveBeenCalledOnce();
  });

  it("doesn't reopen when the install was refused", async () => {
    const { quitAndInstall, setBeforeInstallHook } = await load();
    const hook = vi.fn(async () => false);
    setBeforeInstallHook(hook);
    quitAndInstall({ interactive: true });
    await vi.waitFor(() => expect(hook).toHaveBeenCalled());
    mocks.updater.emit("error", new Error("offline"));
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
    expect(mocks.app.relaunch).not.toHaveBeenCalled();
  });

  it("reopens the .deb's own app, not the AppImage it was started from", async () => {
    fs.writeFileSync(path.join(resources, "package-type"), "deb");
    vi.stubEnv("APPIMAGE", "/home/u/Other.AppImage");
    const { quitAndInstall } = await load();
    mocks.updater.quitAndInstall.mockImplementation(() =>
      mocks.updater.emit("error", new Error("pkexec: dismissed")),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    quitAndInstall({ interactive: true });
    await vi.waitFor(() => expect(mocks.app.relaunch).toHaveBeenCalledWith(undefined));
  });
});

describe("a .deb install nobody at the desk asked for", () => {
  it("is refused before anything shuts down", async () => {
    fs.writeFileSync(path.join(resources, "package-type"), "deb");
    const { quitAndInstall, setBeforeInstallHook, unattendedInstallRefusal } = await load();
    const hook = vi.fn(async () => true);
    setBeforeInstallHook(hook);
    expect(unattendedInstallRefusal()).toMatch(/password/);
    quitAndInstall({ interactive: false });
    await new Promise((resolve) => setImmediate(resolve));
    expect(hook).not.toHaveBeenCalled();
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  });
});
