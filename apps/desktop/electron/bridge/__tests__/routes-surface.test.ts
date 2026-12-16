/**
 * The routing surface: which shared methods the desktop answers
 * through a remote host's server.
 *
 * A missing `route` is silent — the call runs here, against a host whose
 * records are not here any more — so every method of a namespace that holds
 * host state has to say where it runs: a `RouteRule`, or `LOCAL_ROUTE` for
 * one the desktop answers whatever host it touches (a merged read, a write
 * that fans out itself). And a method routed to a host is only useful if
 * the host's table answers it.
 */

import { describe, expect, it } from "vitest";

import { DESKTOP_TABLE } from "../handlers";
import { SERVER_METHODS } from "../server-methods";
import { LOCAL_ROUTE, type Method } from "../method";
import { ROUTES, wakesHost } from "../routes";
import { HOST_TABLE } from "../../host-server/handlers";

/** The namespaces that read or write a host's projects, layout or agents. */
const ROUTED_NAMESPACES = [
  "projects",
  "layout",
  "agents",
  "sessions",
  "github",
  "chat",
  "linear",
  "pasteImage",
  "notifications",
];

const methods = SERVER_METHODS as unknown as Record<string, Method>;

function inNamespace(key: string, ns: string): boolean {
  return key.startsWith(`${ns}.`) && !key.slice(ns.length + 1).includes(".");
}

describe("routing surface", () => {
  it.each(ROUTED_NAMESPACES)("every %s method declares a route or LOCAL_ROUTE", (ns) => {
    const keys = Object.keys(methods).filter((key) => inNamespace(key, ns));
    expect(keys.length).toBeGreaterThan(0);
    const undeclared = keys.filter((key) => methods[key].rules.route === undefined);
    expect(undeclared).toEqual([]);
  });

  it("collects every rule but LOCAL_ROUTE into the desktop table", () => {
    for (const [key, entry] of Object.entries(methods)) {
      const route = entry.rules.route;
      if (route === undefined || route === LOCAL_ROUTE) {
        expect(DESKTOP_TABLE.routes.has(key)).toBe(false);
      } else {
        expect(DESKTOP_TABLE.routes.get(key)).toEqual(route);
      }
    }
  });

  it("routes only methods a host server answers", () => {
    const unanswered = [...DESKTOP_TABLE.routes.keys()].filter(
      (key) => !(key in HOST_TABLE.handlers),
    );
    expect(unanswered).toEqual([]);
  });

  it("reads each route's target off an argument the method takes", () => {
    for (const [key, rule] of DESKTOP_TABLE.routes) {
      // A delegated call names no argument.
      if (rule.by === "delegated") continue;
      const fn = DESKTOP_TABLE.handlers[key] as (...args: unknown[]) => unknown;
      // `fn.length` counts the context and every parameter before the first
      // with a default.
      expect({ key, inRange: rule.arg < fn.length - 1 }).toEqual({ key, inRange: true });
    }
  });

  it("agrees with the route manifest", () => {
    // `merge`, `split` and `home` are all `LOCAL_ROUTE` on a table.
    const disagree = Object.entries(methods)
      .filter(([key, entry]) => entry.rules.route !== undefined && key in ROUTES)
      .filter(([key, entry]) => {
        const manifest = ROUTES[key];
        const route = entry.rules.route;
        return manifest === "merge" || manifest === "split" || manifest === "home"
          ? route !== LOCAL_ROUTE
          : JSON.stringify(route) !== JSON.stringify(manifest);
      })
      .map(([key]) => key);
    expect(disagree).toEqual([]);
  });

  it.each(ROUTED_NAMESPACES)("lists every %s method in the route manifest", (ns) => {
    const keys = Object.keys(methods).filter((key) => inNamespace(key, ns));
    expect(keys.filter((key) => !(key in ROUTES))).toEqual([]);
  });

  it("lists in the manifest only methods that declare a route", () => {
    const stray = Object.keys(ROUTES).filter((key) => methods[key]?.rules.route === undefined);
    expect(stray).toEqual([]);
  });

  it("routes a remote pane's terminal by pane, and keeps viewport reports home", () => {
    for (const name of ["create", "attach", "reset", "write", "resize", "claimWinsize", "close", "detach"]) {
      expect({ name, route: DESKTOP_TABLE.routes.get(`pty.${name}`)?.by }).toEqual({ name, route: "pane" });
    }
    // A new pane's host is in its create's and reset's options.
    expect(DESKTOP_TABLE.routes.get("pty.create")).toEqual({ by: "pane", arg: 0, hostOpt: 4 });
    expect(DESKTOP_TABLE.routes.get("pty.reset")).toEqual({ by: "pane", arg: 0, hostOpt: 4 });
    // Only a desktop window has a prewarmed session.
    expect(DESKTOP_TABLE.routes.has("pty.consumePrewarmed")).toBe(false);
    expect(ROUTES["layout.reportViewport"]).toBe("home");
    expect(DESKTOP_TABLE.routes.has("layout.reportViewport")).toBe(false);
  });
});

describe("branch and diff watches, split across the servers", () => {
  const SPLIT = ["branches.start", "branches.stop", "diffs.start", "diffs.stop"];

  it("lists each watch's start and stop as split, and nothing else", () => {
    const split = Object.entries(ROUTES)
      .filter(([, route]) => route === "split")
      .map(([key]) => key);
    expect(split.sort()).toEqual([...SPLIT].sort());
  });

  it("answers them on the desktop's own server and on a host server", () => {
    for (const key of SPLIT) {
      expect({ key, desktop: key in DESKTOP_TABLE.handlers }).toEqual({ key, desktop: true });
      expect({ key, routed: DESKTOP_TABLE.routes.has(key) }).toEqual({ key, routed: false });
      expect({ key, host: key in HOST_TABLE.handlers }).toEqual({ key, host: true });
    }
  });
});

describe("which routed calls wake a sleeping host", () => {
  it("wakes for opening a pane, a workspace or an agent's work", () => {
    for (const key of ["pty.create", "pty.attach", "projects.createWorktree", "layout.apply", "chat.send"]) {
      const [ns, method] = key.split(".");
      expect({ key, wakes: wakesHost(ns, method) }).toEqual({ key, wakes: true });
    }
  });

  it("never wakes for a read, or for what a viewer does to its own view", () => {
    for (const key of [
      "projects.listLocalBranches",
      "projects.canQuickMerge",
      "chat.getHistory",
      "github.getPrsForBranches",
      "github.getMyOpenPrs",
      "github.checkStatus",
      "pty.write",
      "pty.resize",
      "pty.detach",
      "agents.markSeen",
      "hosts.discoverAgents",
      "hosts.discoverModels",
    ]) {
      const [ns, method] = key.split(".");
      expect({ key, wakes: wakesHost(ns, method) }).toEqual({ key, wakes: false });
    }
  });

  it("answers hosts.wake and hosts.stop at home", () => {
    expect(ROUTES["hosts.wake"]).toBe("home");
    expect(ROUTES["hosts.stop"]).toBe("home");
    expect(DESKTOP_TABLE.routes.has("hosts.wake")).toBe(false);
  });
});
