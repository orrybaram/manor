import { describe, expect, it, vi } from "vitest";
import { createHostFileResolver } from "../host-file-resolver";

const ws = { path: "/repo", hostId: "box" };

describe("createHostFileResolver", () => {
  it("batches candidates into one host call and caches hits and misses", async () => {
    let clock = 1_000;
    const resolve = vi.fn(async (_ws, paths: string[]) =>
      paths.filter((p) => p.endsWith("title.png")),
    );
    const resolver = createHostFileResolver(resolve, () => clock);

    const first = await resolver.resolve(ws, [
      "/repo/.playtest/title.png",
      "/repo/.playtest/missing.png",
    ]);
    expect([...first]).toEqual(["/repo/.playtest/title.png"]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(ws, [
      "/repo/.playtest/title.png",
      "/repo/.playtest/missing.png",
    ]);

    // Repeat hover within TTL: zero RPCs.
    clock += 2_000;
    const second = await resolver.resolve(ws, [
      "/repo/.playtest/title.png",
      "/repo/.playtest/missing.png",
    ]);
    expect([...second]).toEqual(["/repo/.playtest/title.png"]);
    expect(resolve).toHaveBeenCalledTimes(1);

    // After miss TTL (5s), only the miss is re-checked; the hit stays cached.
    clock += 4_000;
    await resolver.resolve(ws, [
      "/repo/.playtest/title.png",
      "/repo/.playtest/missing.png",
    ]);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenLastCalledWith(ws, ["/repo/.playtest/missing.png"]);
  });

  it("shares an in-flight request for the same path", async () => {
    let finish!: (paths: string[]) => void;
    const resolve = vi.fn(
      () => new Promise<string[]>((r) => { finish = r; }),
    );
    const resolver = createHostFileResolver(resolve, () => 1_000);

    const p1 = resolver.resolve(ws, ["/repo/.playtest/title.png"]);
    const p2 = resolver.resolve(ws, ["/repo/.playtest/title.png"]);
    expect(resolve).toHaveBeenCalledTimes(1);

    finish(["/repo/.playtest/title.png"]);
    expect([...(await p1)]).toEqual(["/repo/.playtest/title.png"]);
    expect([...(await p2)]).toEqual(["/repo/.playtest/title.png"]);
  });

  it("backs off per host when the host is unreachable", async () => {
    let clock = 1_000;
    const resolve = vi.fn(async () => {
      throw new Error("host unreachable");
    });
    const resolver = createHostFileResolver(resolve, () => clock);

    expect([...(await resolver.resolve(ws, ["/repo/a.png"]))]).toEqual([]);
    expect(resolve).toHaveBeenCalledTimes(1);

    // Within backoff window: does not retry.
    clock += 10_000;
    expect([...(await resolver.resolve(ws, ["/repo/b.png"]))]).toEqual([]);
    expect(resolve).toHaveBeenCalledTimes(1);

    // After 30s backoff: retries.
    clock += 25_000;
    expect([...(await resolver.resolve(ws, ["/repo/b.png"]))]).toEqual([]);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
});
