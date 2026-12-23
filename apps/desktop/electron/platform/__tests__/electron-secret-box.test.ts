import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  app: { commandLine: { hasSwitch: vi.fn(() => false), appendSwitch: vi.fn() } },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: (s: string) => Buffer.from(`sealed:${s}`),
    decryptString: (b: Buffer) => b.toString().replace("sealed:", ""),
  },
}));
vi.mock("electron", () => electron);

import { electronSecretBox as box, preferSystemKeyring } from "../electron-secret-box";
import { SecretBoxUnavailableError } from "../secret-box";

const realPlatform = process.platform;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value });

beforeEach(() => {
  vi.clearAllMocks();
  setPlatform("linux");
});
afterEach(() => {
  setPlatform(realPlatform);
  electron.safeStorage.isEncryptionAvailable.mockReturnValue(true);
});

describe("electronSecretBox on Linux", () => {
  it("seals with a keyring", async () => {
    expect(box.available()).toBe(true);
    const sealed = await box.encrypt(Buffer.from("key"));
    expect((await box.decrypt(sealed)).toString()).toBe("key");
  });

  it("refuses to store without one, and says what to do", async () => {
    electron.safeStorage.isEncryptionAvailable.mockReturnValue(false);
    expect(box.available()).toBe(false);
    await expect(box.encrypt(Buffer.from("key"))).rejects.toThrow(/No system keyring/);
  });

  it("reports a missing keyring as unavailable, not as a corrupt file", async () => {
    electron.safeStorage.isEncryptionAvailable.mockReturnValue(false);
    await expect(box.decrypt(Buffer.from("x"))).rejects.toBeInstanceOf(SecretBoxUnavailableError);
  });

  it("leaves the macOS Keychain to answer for itself", async () => {
    setPlatform("darwin");
    electron.safeStorage.isEncryptionAvailable.mockReturnValue(false);
    expect((await box.decrypt(Buffer.from("sealed:key"))).toString()).toBe("key");
  });
});

describe("preferSystemKeyring", () => {
  const append = electron.app.commandLine.appendSwitch;

  it("asks for the Secret Service on an unrecognised desktop", () => {
    preferSystemKeyring({ XDG_CURRENT_DESKTOP: "sway" });
    expect(append).toHaveBeenCalledWith("password-store", "gnome-libsecret");
  });

  it("leaves KDE, an explicit choice and macOS alone", () => {
    preferSystemKeyring({ XDG_CURRENT_DESKTOP: "KDE" });
    electron.app.commandLine.hasSwitch.mockReturnValueOnce(true);
    preferSystemKeyring({ XDG_CURRENT_DESKTOP: "sway" });
    setPlatform("darwin");
    preferSystemKeyring({});
    expect(append).not.toHaveBeenCalled();
  });
});
