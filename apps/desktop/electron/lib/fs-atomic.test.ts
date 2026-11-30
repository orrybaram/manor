import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeFileAtomic, writeFileAtomicAsync } from "./fs-atomic";

describe("writeFileAtomicAsync", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-fs-atomic-"));
    file = path.join(dir, "nested", "state.enc");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("creates the directory and writes the file with the mode", async () => {
    await writeFileAtomicAsync(file, "hello", { mode: 0o600 });
    expect(fs.readFileSync(file, "utf8")).toBe("hello");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("restates the mode on an existing file", async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "old", { mode: 0o644 });
    await writeFileAtomicAsync(file, "new", { mode: 0o600 });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("leaves the old file intact, and no temp file, when the rename never happens", async () => {
    await writeFileAtomicAsync(file, "old");
    vi.spyOn(fs.promises, "rename").mockRejectedValueOnce(new Error("killed"));
    await expect(writeFileAtomicAsync(file, "new")).rejects.toThrow("killed");
    expect(fs.readFileSync(file, "utf8")).toBe("old");
    expect(fs.readdirSync(path.dirname(file))).toEqual(["state.enc"]);
  });

  it("lands the later of two racing writes whole", async () => {
    await Promise.all([
      writeFileAtomicAsync(file, "a".repeat(100_000)),
      writeFileAtomicAsync(file, "b".repeat(100_000)),
    ]);
    const text = fs.readFileSync(file, "utf8");
    expect(text === "a".repeat(100_000) || text === "b".repeat(100_000)).toBe(true);
  });
});

describe("writeFileAtomic", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-fs-atomic-sync-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes through a temp file of its own, not a shared `<file>.tmp`, leaving none behind", () => {
    const file = path.join(dir, "a", "settings.json");
    fs.mkdirSync(path.dirname(file));
    // Another writer's temp file under the old fixed name.
    fs.writeFileSync(`${file}.tmp`, "someone else's partial write");
    writeFileAtomic(file, "one");
    writeFileAtomic(file, "two");
    expect(fs.readFileSync(file, "utf8")).toBe("two");
    expect(fs.readFileSync(`${file}.tmp`, "utf8")).toBe("someone else's partial write");
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual(["settings.json", "settings.json.tmp"]);
  });

  it("writes a symlinked file's target, keeping the link and the target's mode", () => {
    const real = path.join(dir, "dotfiles", "settings.json");
    fs.mkdirSync(path.dirname(real));
    fs.writeFileSync(real, "{}", { mode: 0o600 });
    fs.chmodSync(real, 0o600);
    const link = path.join(dir, "home", ".gemini", "settings.json");
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(real, link);

    writeFileAtomic(link, '{"a":1}');

    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf8")).toBe('{"a":1}');
    expect(fs.statSync(real).mode & 0o777).toBe(0o600);
  });

  it("keeps an existing file's mode, and applies a given one", () => {
    const file = path.join(dir, "f");
    fs.writeFileSync(file, "x");
    fs.chmodSync(file, 0o640);
    writeFileAtomic(file, "y");
    expect(fs.statSync(file).mode & 0o777).toBe(0o640);
    writeFileAtomic(file, "z", { mode: 0o600 });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("removes its temp file and leaves the target when the rename fails", () => {
    // A directory in the file's place: the rename over it fails.
    const file = path.join(dir, "f");
    fs.mkdirSync(file);
    fs.writeFileSync(path.join(file, "inside"), "x");
    expect(() => writeFileAtomic(file, "new")).toThrow();
    expect(fs.readdirSync(dir)).toEqual(["f"]);
    expect(fs.readdirSync(file)).toEqual(["inside"]);
  });
});
