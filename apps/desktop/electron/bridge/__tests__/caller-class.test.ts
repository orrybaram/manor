/**
 * What a caller's *class* changes, and nothing else.
 *
 * Dispatch knows two kinds of caller: `local`, an Electron renderer window on
 * this machine, authenticated by being one, and `device`, a paired device
 * that got past remote control's token check. One table answers both,
 * and exactly two things read the difference:
 *
 * - **`LOCAL_ONLY`** — fifteen methods a device may not call. It is asserted here through real dispatch, method by method,
 *   because the whole point is that the refusal is a decision written
 *   down rather than an absence: a `Set` entry is one line to delete, and
 *   deleting it has to fail something. The last block pins the membership
 *   by name; the rest pin what membership *does*.
 * - **The audit log** — a device's mutating calls leave a line, and a local
 *   caller's never do, whatever they touch. A line per window would be a log
 *   of the app using itself, and it would bury the lines that are about
 *   somebody else's phone.
 *
 * The handlers are stubs on purpose. What each method *does* is tested where
 * it lives; what is tested here is the two decisions dispatch makes before it
 * calls one, and a stub is the only way to see that a refused call never
 * reached its handler at all.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, beforeEach, afterEach } from "vitest";

import type { HostDeps } from "../../ipc/types";
import { RemoteAuditLog } from "../../remote-control/audit";
import { addRendererBroadcastSink } from "../../renderer-broadcast";
import { DESKTOP_TABLE } from "../handlers";
import type { BridgeHandler, HandlerTable } from "../method";
import { BridgeServer } from "../server";
import {
  UNAVAILABLE_CODE,
  UNAVAILABLE_HOST_CODE,
  type BridgeConnection,
} from "../types";

const {
  handlers: HANDLERS,
  localOnly: LOCAL_ONLY,
  mutating: MUTATING,
  secretFirstArg: SECRET_FIRST_ARG,
} = DESKTOP_TABLE;

function makeConnection(
  id: string,
  callerClass: "local" | "owner" | "device",
): BridgeConnection {
  return {
    id,
    callerClass,
    deviceId: callerClass === "device" ? id : null,
    deviceLabel: callerClass === "device" ? "Orry's phone" : null,
    send: () => {},
  };
}

const deps = { getRendererWindows: () => [] } as unknown as HostDeps;

/** The real table's keys, with stubs that record who got through. */
function stubTable(called: string[]): Record<string, BridgeHandler<HostDeps>> {
  return Object.fromEntries(
    Object.keys(HANDLERS).map((method) => [
      method,
      (() => {
        called.push(method);
        return "answered";
      }) as BridgeHandler<HostDeps>,
    ]),
  );
}

/** A server over the desktop table's rules, and `handlers` in its place. */
function serverOver(
  handlers: Record<string, BridgeHandler<HostDeps>>,
  overrides: Partial<HandlerTable<HostDeps>> = {},
  audit?: RemoteAuditLog,
): BridgeServer<HostDeps> {
  return new BridgeServer(deps, {
    table: { ...DESKTOP_TABLE, handlers, ...overrides },
    events: addRendererBroadcastSink,
    audit,
  });
}

function invoke(
  server: BridgeServer<HostDeps>,
  connection: BridgeConnection,
  method: string,
  args: unknown[] = [],
) {
  const at = method.lastIndexOf(".");
  return server.dispatch(connection, {
    kind: "invoke",
    id: "1",
    ns: at === -1 ? method : method.slice(0, at),
    method: at === -1 ? method : method.slice(at + 1),
    args,
  });
}

describe("LOCAL_ONLY, through dispatch", () => {
  let server: BridgeServer<HostDeps>;
  let called: string[];

  beforeEach(() => {
    called = [];
    server = serverOver(stubTable(called));
  });

  afterEach(() => server.dispose());

  it.each([...LOCAL_ONLY])("refuses a device calling %s", async (method) => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    const result = await invoke(server, device, method);

    expect(result).toMatchObject({ ok: false, code: UNAVAILABLE_CODE });
    // Refused *before* the handler: nothing was half-done on the way out, and
    // the device cannot tell a refusal from a method that does not exist.
    expect(called).toEqual([]);
  });

  it.each([...LOCAL_ONLY])(
    "lets the user at the machine call %s",
    async (method) => {
      const window = makeConnection("11", "local");
      server.accept(window);

      const result = await invoke(server, window, method);

      expect(result).toMatchObject({ ok: true, result: "answered" });
      expect(called).toEqual([method]);
    },
  );

  // The owner class is a host server's. The desktop's table
  // does not name owners in `localOnlyCallers`, so one that reached it would
  // be held to a device's rules, never trusted with what a window may do.
  it.each([...LOCAL_ONLY])(
    "refuses an owner calling %s on the desktop's server",
    async (method) => {
      const owner = makeConnection("own-1", "owner");
      server.accept(owner);

      const result = await invoke(server, owner, method);

      expect(result).toMatchObject({ ok: false, code: UNAVAILABLE_CODE });
      expect(called).toEqual([]);
    },
  );

  it("refuses an absent method the same way it refuses a listed one", async () => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    const absent = await invoke(server, device, "pty.frobnicate");
    const listed = await invoke(server, device, "viewport.load");

    expect(absent).toEqual({
      id: "1",
      kind: "result",
      ok: false,
      code: UNAVAILABLE_CODE,
      error: "pty.frobnicate is not available in the browser",
    });
    expect(listed).toEqual({
      id: "1",
      kind: "result",
      ok: false,
      code: UNAVAILABLE_CODE,
      error: "viewport.load is not available in the browser",
    });
  });
});

/**
 * The table says what kind of server answers: who may call
 * `LOCAL_ONLY`, and the refusal everyone else gets. A host server's names the
 * owner and not a window.
 */
describe("a table's localOnlyCallers and unavailable", () => {
  let server: BridgeServer<HostDeps>;
  let called: string[];

  beforeEach(() => {
    called = [];
    server = serverOver(stubTable(called), {
      localOnlyCallers: new Set(["owner"]),
      unavailable: { code: UNAVAILABLE_HOST_CODE, where: "on this host" },
    });
  });

  afterEach(() => server.dispose());

  it("lets a listed caller class through", async () => {
    const owner = makeConnection("own-1", "owner");
    server.accept(owner);

    const result = await invoke(server, owner, "remoteControl.pair");

    expect(result).toMatchObject({ ok: true, result: "answered" });
    expect(called).toEqual(["remoteControl.pair"]);
  });

  it("refuses any other with the table's own refusal", async () => {
    const window = makeConnection("11", "local");
    server.accept(window);

    const result = await invoke(server, window, "remoteControl.pair");

    expect(result).toEqual({
      id: "1",
      kind: "result",
      ok: false,
      code: UNAVAILABLE_HOST_CODE,
      error: "remoteControl.pair is not available on this host",
    });
    expect(called).toEqual([]);
  });
});

/**
 * `bridge.ping`: a page's liveness check, answered by the
 * server itself for every caller class, whatever its table holds or refuses,
 * and never handed to a handler.
 */
describe("bridge.ping", () => {
  const tables: Array<[string, Partial<HandlerTable<HostDeps>>]> = [
    ["the desktop's table", {}],
    [
      "a host server's table",
      {
        localOnlyCallers: new Set(["owner"]),
        unavailable: { code: UNAVAILABLE_HOST_CODE, where: "on this host" },
      },
    ],
  ];

  describe.each(tables)("on %s", (_name, overrides) => {
    it.each(["local", "owner", "device"] as const)(
      "is answered for a %s caller, before the table",
      async (callerClass) => {
        const called: string[] = [];
        const server = serverOver(stubTable(called), overrides);
        const connection = makeConnection("c-1", callerClass);
        server.accept(connection);

        const answer = await server.receive(connection, {
          kind: "invoke",
          id: "7",
          ns: "bridge",
          method: "ping",
          args: [],
        });

        expect(answer).toEqual({ id: "7", kind: "result", ok: true, result: null });
        expect(called).toEqual([]);
        server.dispose();
      },
    );
  });
});

describe("the audit log, by caller class", () => {
  let dir: string;
  let audit: RemoteAuditLog;
  let server: BridgeServer<HostDeps>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-caller-class-"));
    audit = new RemoteAuditLog(path.join(dir, "remote-audit.jsonl"));
    server = serverOver(stubTable([]), {}, audit);
  });

  afterEach(() => {
    server.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes a line for a device's mutating call, naming what it pointed at", async () => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    await invoke(server, device, "preferences.set", ["defaultEditor", "vim"]);

    expect(audit.read()).toMatchObject([
      {
        deviceId: "dev-1",
        deviceLabel: "Orry's phone",
        transport: "bridge",
        route: "preferences.set",
        // The key, never the value: `bridgeTarget` takes the first primitive
        // argument and the rest of the call is not recorded at all.
        target: "defaultEditor",
        outcome: "sent",
        status: 200,
      },
    ]);
  });

  it("writes nothing for the user at the machine, mutating or not", async () => {
    const window = makeConnection("11", "local");
    server.accept(window);

    await invoke(server, window, "preferences.set", ["defaultEditor", "vim"]);
    await invoke(server, window, "projects.remove", ["p1"]);
    await invoke(server, window, "pty.close", ["pane-1"]);

    expect(audit.read()).toEqual([]);
  });

  it("writes nothing for a device's read", async () => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    await invoke(server, device, "projects.getAll");
    await invoke(server, device, "agents.getActive");

    expect(MUTATING.has("projects.getAll")).toBe(false);
    expect(audit.read()).toEqual([]);
  });

  /**
   * A pasted image is audited once, at the write, with the pane
   * as target. Its chunks are not: a 16 MiB image is 32 of them, so they
   * would bury the log, and a body is never recorded anyway.
   */
  it("audits a pasted image's commit, not its chunks", () => {
    expect(MUTATING.has("pasteImage.commit")).toBe(true);
    expect(MUTATING.has("pasteImage.chunk")).toBe(false);
  });

  /**
   * No state changed, but something happened: a paired device asked for
   * real power it is denied, and `remoteControl.pair` from a stolen token is
   * the single most important line this log can hold. The HTTP transport
   * already records its refusals as `rejected`; the bridge staying silent on
   * the same event would be the two transports of one gate disagreeing.
   */
  it("writes a rejected line when a device is refused a LOCAL_ONLY method", async () => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    await invoke(server, device, "remoteControl.pair", ["laptop", "full"]);

    expect(audit.read()).toMatchObject([
      {
        deviceId: "dev-1",
        route: "remoteControl.pair",
        target: "laptop",
        outcome: "rejected",
        status: 403,
      },
    ]);
  });

  it("never writes the secret a refused credential call carried", async () => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    await invoke(server, device, "linear.connect", ["lin_api_stolen"]);

    const [line] = audit.read();
    expect(line).toMatchObject({
      route: "linear.connect",
      outcome: "rejected",
    });
    expect(line.target).toBeNull();
    expect(JSON.stringify(audit.read())).not.toContain("lin_api_stolen");
  });

  it("writes nothing for a method that is not on the table at all", async () => {
    const device = makeConnection("dev-1", "device");
    server.accept(device);

    await invoke(server, device, "pty.frobnicate", ["pane-1"]);

    expect(audit.read()).toEqual([]);
  });
});

/**
 * The handler table's own refusal list, pinned by name: a
 * method absent from `HANDLERS` is refused by not existing, and a method
 * present but named here is refused on purpose, in writing, instead of by an
 * accident of the preload never implementing it. The blocks above pin what
 * membership *does*; this one pins who the members are.
 */
describe("the bridge's LOCAL_ONLY", () => {
  it("is exactly the methods that name a window or a per-host resource", () => {
    expect([...LOCAL_ONLY].sort()).toEqual(
      [
        // One prewarmed session per host.
        "pty.consumePrewarmed",
        "pty.updatePrewarmCwd",
        // The desk's own viewport file, and the reply half
        // of an app-command addressed to the primary window only.
        "viewport.load",
        "viewport.save",
        "appCommands.result",
        // The keybindings page is read-only on web
        // and a popout's forwarded command names a
        // window a device does not have.
        "keybindings.set",
        "keybindings.reset",
        "keybindings.resetAll",
        "keybindings.runInMainWindow",
        // The keys, and the lock they turn. A stolen
        // `full` token that can pair more devices is a token that survives
        // its own revocation, and one that can turn remote control off can lock
        // the owner out of taking it back. `getStatus` is absent from this list
        // on purpose — a device's settings page may read the surface it is
        // on.
        "remoteControl.setEnabled",
        "remoteControl.startRelay",
        "remoteControl.pair",
        // A new link for a device that has not connected yet.
        "remoteControl.reissue",
        "remoteControl.resetRelayAddress",
        "remoteControl.revoke",
        "remoteControl.stopRelay",
        // Asking for remote control on every launch would bring a revoked
        // device's way in back after the next restart.
        "remoteControl.setStartOnLaunch",
        // The one method in the whole surface that takes a raw credential as
        // an argument. Everything else Linear does hands back the result of
        // using the stored key and crosses like any other read.
        "linear.connect",
        // Pairing a phone with a host's server, and the keys
        // that go with it — the same grant as `remoteControl.pair`.
        "hosts.serverStatus",
        "hosts.pairDevice",
        "hosts.revokeDevice",
        "hosts.resetPairingKeys",
        // Sends this computer's Linear key to a host.
        "hosts.setLinearOnHost",
        // Lets the desktop pair its phones on a host, or revokes them.
        "hosts.setLinkPhones",
        "hosts.setOpenUrls",
        "hosts.answerOpenUrl",
        // Stopping a box is the desktop user's call; waking one
        // is not refused, since a phone wakes a host through home.
        "hosts.stop",
        // Runs the user's recipe commands on this machine.
        "hosts.addRecipeHost",
        // Writes scripts that this machine will run.
        "hosts.createRecipe",
        "hosts.listTemplates",
        // Runs docker / kubectl on this machine with its config.
        "hosts.checkTemplate",
        // Opens apps and runs docker pull / build on this machine.
        "hosts.runTemplateFix",
        // Writes units onto a host and runs commands there.
        "hosts.setSupervised",
        // Runs `manor-host secrets encrypt` on a host.
        "hosts.encryptKeys",
        // Writes a recipe this machine will run; forgets a host
        // for every viewer and may destroy its box; names what that loses.
        "hosts.createCustomRecipe",
        "hosts.remove",
        "hosts.projectsOnHost",
        // Profiles this machine runs recipes from.
        "hostProfiles.list",
        "hostProfiles.save",
        "hostProfiles.remove",
        "hostProfiles.setSignIn",
        "hostProfiles.removeSignIn",
        "hostProfiles.restartPods",
        // Starts a box from a profile on this machine.
        "projects.openInNewHost",
        // Reads this machine's home: its CLIs, Ghostty config and repos.
        "firstRun.facts",
        // Reads a project's checkout and gh's sign-in on this machine.
        "firstRun.setupBrief",
      ].sort(),
    );
  });

  /**
   * The half of the namespace that is *not* refused. Pinned beside the list
   * above because "read-only on web" is a claim about both halves, and a
   * future edit that widened `LOCAL_ONLY` to the whole namespace would leave
   * a paired device's own settings page unable to say whether the host is
   * reachable — while still passing the assertion above.
   */
  it("leaves remote control's read reachable from a device", () => {
    expect(LOCAL_ONLY.has("remoteControl.getStatus")).toBe(false);
  });

  /**
   * `MUTATING` decides what lands in the audit log, and `bridgeTarget` puts
   * the first string argument of an audited call in its `target` field. For
   * `linear.connect` that argument is the API key.
   *
   * Asserted over `SECRET_FIRST_ARG` rather than over that one name, because
   * the rule is about the class and not about Linear: a method that *takes* a
   * credential goes in that set, and this is what the set is for.
   * `surface.ts` makes the same assertion at compile time; this one is here
   * because this is the file somebody reads when they want to know what a
   * device may do.
   */
  it("never audits a method whose first argument is a credential", () => {
    expect([...SECRET_FIRST_ARG]).toEqual(["linear.connect"]);
    for (const method of SECRET_FIRST_ARG) {
      expect(MUTATING.has(method)).toBe(false);
    }
  });

  /**
   * The other direction, and the one that would rot silently: every name in
   * `LOCAL_ONLY` has to be a method the table actually has. A refusal for a
   * method that no longer exists refuses nothing, and reads in a diff exactly
   * like one that does.
   */
  it("names only methods that are on the table", () => {
    for (const method of LOCAL_ONLY) {
      expect(Object.keys(HANDLERS)).toContain(method);
    }
  });

  /**
   * What a `full` device's bridge surface *is*, said once: the table, minus
   * the refusals. There is no third list and no per-method gate — `dispatch`
   * looks the method up and asks `LOCAL_ONLY` about the caller's class, and
   * that is the whole of it.
   */
  it("is the whole of what a paired device may not reach on the bridge", () => {
    const table = Object.keys(HANDLERS);
    const reachable = table.filter((method) => !LOCAL_ONLY.has(method));
    const refused = table.filter((method) => LOCAL_ONLY.has(method));

    expect(refused.sort()).toEqual([...LOCAL_ONLY].sort());
    expect(reachable).toHaveLength(table.length - LOCAL_ONLY.size);
    // Not a token subset: the reads, the writes and the whole of `pty` are in
    // it, by design.
    expect(reachable).toContain("pty.create");
    expect(reachable).toContain("projects.removeWorktree");
    expect(reachable).toContain("git.commit");
    expect(reachable).toContain("remoteControl.getStatus");
  });
});
