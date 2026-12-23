import * as net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { isLocalPortFree } from "../providers/connect-and-forward";

const servers: net.Server[] = [];

function listen(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((s) => s.destroy());
    servers.push(server);
    server.once("error", reject);
    server.listen(0, host, () => resolve((server.address() as net.AddressInfo).port));
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

describe("isLocalPortFree", () => {
  it.each(["127.0.0.1", "0.0.0.0", "::1"])("sees a server on %s", async (host) => {
    let port: number;
    try {
      port = await listen(host);
    } catch (err) {
      // A machine with no IPv6 has no ::1 to clash with.
      if (host === "::1" && (err as NodeJS.ErrnoException).code === "EADDRNOTAVAIL") return;
      throw err;
    }
    expect(await isLocalPortFree(port)).toBe(false);
  });

  it("is true once nothing listens there", async () => {
    const port = await listen("127.0.0.1");
    await new Promise((r) => servers.pop()!.close(r));
    expect(await isLocalPortFree(port)).toBe(true);
  });
});
