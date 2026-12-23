import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeServer } from "../../bridge/server";
import type { BridgeConnection } from "../../bridge/types";
import { createBroadcastBus } from "../../renderer-broadcast";
import { remoteOpenUrlFile } from "../../paths";
import { ensureOpenUrlScript } from "../../terminal-host/open-url";
import { answerCliRequest } from "../cli-relay";
import { OpenUrlRelay, type OpenUrlRequest } from "../open-url";

describe("OpenUrlRelay", () => {
  afterEach(() => void vi.useRealTimers());

  const post = (relay: OpenUrlRelay, body: unknown, ownership: "host" | "pending" = "host") =>
    answerCliRequest(
      { routes: {} as never, ownership: { current: () => ownership }, openUrl: relay },
      { method: "POST", path: "/open-url", body },
    );

  it("passes a program's request to the desktop, and its answer back", async () => {
    const sent: OpenUrlRequest[] = [];
    const relay = new OpenUrlRelay((request) => sent.push(request) > 0);
    const taken = post(relay, { url: "https://a.test/", cwd: "/repo", hostId: "other" });
    expect(sent).toEqual([{ id: expect.any(String), url: "https://a.test/", cwd: "/repo" }]);
    relay.answer(sent[0].id, null);
    expect(await taken).toEqual({ status: 200, body: { ok: true } });

    const refused = post(relay, { url: "https://a.test/" });
    relay.answer(sent[1].id, "this host is blocked");
    expect(await refused).toEqual({ status: 403, body: { error: "this host is blocked" } });
  });

  it("fails with no desktop, one that never answers, or a host not set up", async () => {
    vi.useFakeTimers();
    expect((await post(new OpenUrlRelay(() => false), { url: "https://a.test/" })).status).toBe(503);
    const silent = post(new OpenUrlRelay(() => true), { url: "https://a.test/" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await silent).toMatchObject({ status: 403, body: { error: /did not answer/ } });
    const send = vi.fn(() => true);
    expect((await post(new OpenUrlRelay(send), { url: "https://a.test/" }, "pending")).status).toBe(503);
    expect((await post(new OpenUrlRelay(send), { url: 1 })).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("BridgeServer.ownerSubscriber", () => {
  it("is the desktop's own channel, never a phone or a viewer that subscribed", async () => {
    const bus = createBroadcastBus();
    const bridge = new BridgeServer({} as never, {
      table: { handlers: {} } as never,
      events: bus.subscribe,
    } as never);
    const connect = (id: string, over: Partial<BridgeConnection>) => {
      const connection = {
        id,
        callerClass: "owner",
        deviceId: null,
        deviceLabel: null,
        send: vi.fn(),
        ...over,
      } as BridgeConnection;
      bridge.accept(connection);
      bridge.subscribe(connection, "hostServer", "openUrl");
      return connection;
    };
    connect("phone", { callerClass: "device", deviceId: "d" });
    connect("viewer", { viewer: "desktop" });
    expect(bridge.ownerSubscriber("hostServer", "openUrl")).toBeNull();
    connect("desktop", {});
    expect(bridge.ownerSubscriber("hostServer", "openUrl")).toBe("desktop");
    expect(bridge.ownerSubscriber("hostServer", "busyChanged")).toBeNull();
  });
});

describe("ensureOpenUrlScript", () => {
  it("points BROWSER at the script, unless one is set", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "open-url-"));
    vi.stubEnv("HOME", home);
    try {
      const env: NodeJS.ProcessEnv = {};
      ensureOpenUrlScript(env);
      expect(env.BROWSER).toBe(remoteOpenUrlFile());
      expect(fs.statSync(remoteOpenUrlFile()).mode & 0o111).not.toBe(0);
      const own: NodeJS.ProcessEnv = { BROWSER: "w3m" };
      ensureOpenUrlScript(own);
      expect(own.BROWSER).toBe("w3m");
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
