import { create } from "zustand";
import type { HostServerView, OpenUrlPolicy } from "../electron.d";
import { liveValue } from "../bridge/resync";
import { provideHostLookups } from "../bridge/host-lookups";
import { hostName } from "../lib/hosts";
import { toast } from "../toast";

/** Mirrors `HostSpec` in `electron/backend/types.ts`. */
export type HostSpec = { kind: "ssh"; target: string } | { kind: "recipe"; recipeId: string };

/** Mirrors `HostStatus` in `electron/backend/registry.ts`. */
export type HostStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error"
  /** The box was put to sleep; a write for it wakes it. */
  | "sleeping";

/** Mirrors `ProviderCapabilities` in `electron/backend/providers/types.ts`. */
interface ProviderCapabilities {
  canStop: boolean;
  canDestroy: boolean;
  autoSleep: boolean;
}

/** Mirrors `HostFailure` in `electron/backend/types.ts`. */
export interface HostFailure {
  reason: "auth" | "host-key" | "bootstrap" | "recipe";
  code?: string;
  message: string;
}

/** Mirrors `HostStatusInfo` in `electron/backend/registry.ts`. */
export interface HostStatusInfo {
  hostId: string;
  spec: HostSpec | null;
  /**
   * How the user names a remote host: its ssh target, or a recipe host's
   * recipe name. Absent for the local host. Read it through
   * `hostName` (`lib/hosts.ts`).
   */
  label?: string;
  status: HostStatus;
  error?: string;
  failure?: HostFailure;
  /**
   * With `error`: the box was deleted outside Manor. Its way
   * back is "Start it again" (`wake`) or Remove.
   */
  missing?: boolean;
  progress?: string;
  retryInMs?: number | null;
  /** Epoch ms the next reconnect attempt is due, while `reconnecting`. */
  retryAt?: number;
  warnings?: string[];
  /**
   * The host server's relay room, from its last status. Absent
   * until one has been read; null when the server has no room.
   */
  roomId?: string | null;
  /**
   * Whether the host server takes this window's own viewer stream. Absent until a status has been read; false for an older server.
   */
  viewerBridge?: boolean;
  /**
   * Whether the desktop has handed the host its records: main
   * opens a window's viewer stream only to an adopted host. Absent on a
   * host server's own list and for the local host.
   */
  adopted?: boolean;
  /**
   * The remote host's kind of box and what Manor can do to it,
   * so Wake, Stop and Destroy are offered only where they work. Absent for
   * the local host.
   */
  providerKind?: "ssh" | "recipe";
  capabilities?: ProviderCapabilities;
  /** Whether an agent on the host is working. */
  busy?: boolean;
  /** Which box hooks (`on-busy`, `on-idle`) the host's server found. */
  hooks?: { onBusy: boolean; onIdle: boolean };
  /**
   * The recipe stops the box after `idleStopMinutes` only while this desktop
   * is awake: nothing on the box does it with the lid closed.
   */
  idleStopNote?: boolean;
  /** The recipe's `idleStopMinutes`, for that note. */
  idleStopMinutes?: number;
  /** The host profile the host was made from. */
  profileId?: string;
  /**
   * The project the host was made for: other projects' host
   * lists leave it out, softly.
   */
  forProject?: string;
  /** The recipe's bundled template: `docker`, `kubernetes`. */
  template?: string;
}

/**
 * Live mirror of `BackendRegistry.list()`. One subscription, one
 * shape, pushed from main — the project settings host field and the
 * status-bar indicator read the same store so they can never disagree about
 * whether a host is reachable. Mirrors `remote-control-store.ts`.
 */
interface HostState {
  hosts: HostStatusInfo[];
  busy: boolean;
  /**
   * Each remote host's server as the Hosts page shows it, for the
   * hosts something has asked about (`refreshServer`). Kept current by the
   * two server events.
   */
  servers: Record<string, HostServerView>;
  /** Read one host's server status and paired phones in a single call. */
  refreshServer: (hostId: string) => Promise<void>;
  /**
   * "Phones paired with this Mac can reach <host>". Off revokes
   * the pairings this desktop minted there.
   */
  setLinkPhones: (hostId: string, on: boolean) => Promise<void>;
  /** "Programs on <host> can open pages in your browser". */
  setOpenUrls: (hostId: string, policy: OpenUrlPolicy) => Promise<void>;
  /** Registers a new remote host and starts connecting it in the background. */
  addHost: (target: string) => Promise<{ hostId: string; spec: HostSpec }>;
  retryConnect: (hostId: string) => Promise<void>;
  /**
   * Wake a sleeping host, or start a missing one again.
   * Resolves once it is up; its progress shows in its status meanwhile.
   */
  wake: (hostId: string) => Promise<void>;
  /** Put a host's box to sleep. */
  stop: (hostId: string) => Promise<void>;
  /** "Keep Manor running when <host> restarts". */
  setSupervised: (hostId: string, on: boolean) => Promise<void>;
  /**
   * Move a plaintext host's pairing keys under a key Manor makes on the box.
   * Resolves once the host's server has restarted.
   */
  encryptKeys: (hostId: string) => Promise<void>;
  /**
   * Remove a host from Manor; with `destroy`, its box and disk first.
   * Rejects, removing nothing, when the destroy fails.
   */
  removeHost: (hostId: string, destroy: boolean) => Promise<void>;
}

export const useHostStore = create<HostState>((set) => {
  if (window.electronAPI?.hosts) {
    liveValue(
      () => window.electronAPI.hosts.list(),
      (cb) => window.electronAPI.hosts.onStatusChanged(cb),
      (hosts) => set({ hosts }),
    );
  }

  // Only the newest response for a host lands: a reload started later always
  // wins, however the replies are ordered. A host is reloaded on events only
  // once something has asked about it.
  const requests: Record<string, number> = {};
  const refreshServer = async (hostId: string): Promise<void> => {
    const request = (requests[hostId] = (requests[hostId] ?? 0) + 1);
    let view: HostServerView;
    try {
      view = await window.electronAPI.hosts.serverStatus(hostId);
    } catch {
      view = {
        state: "disconnected",
        status: null,
        devices: [],
        linkPhones: true,
        openUrls: "ask",
        linkedDeviceIds: [],
        blockedDevices: [],
        supervisor: null,
        supervise: false,
      };
    }
    if (requests[hostId] !== request) return;
    set((s) => ({ servers: { ...s.servers, [hostId]: view } }));
  };
  const refreshIfWatched = (hostId: string): void => {
    if (hostId in requests) void refreshServer(hostId);
  };
  window.electronAPI?.hosts?.onServerChanged((info) =>
    refreshIfWatched(info.hostId),
  );
  window.electronAPI?.hosts?.onPairingChanged(refreshIfWatched);

  return {
    hosts: [],
    busy: false,
    servers: {},
    refreshServer,

    setLinkPhones: async (hostId: string, on: boolean) => {
      // Shown at once; the `pairingChanged` that follows brings the rest.
      set((s) => {
        const view = s.servers[hostId];
        return view ? { servers: { ...s.servers, [hostId]: { ...view, linkPhones: on } } } : {};
      });
      try {
        await window.electronAPI.hosts.setLinkPhones(hostId, on);
      } finally {
        void refreshServer(hostId);
      }
    },

    setOpenUrls: async (hostId: string, policy: OpenUrlPolicy) => {
      // Shown at once; the `pairingChanged` that follows brings the rest.
      set((s) => {
        const view = s.servers[hostId];
        return view ? { servers: { ...s.servers, [hostId]: { ...view, openUrls: policy } } } : {};
      });
      try {
        await window.electronAPI.hosts.setOpenUrls(hostId, policy);
      } finally {
        void refreshServer(hostId);
      }
    },

    addHost: async (target: string) => {
      set({ busy: true });
      try {
        // Main pushes `hosts:statusChanged` for the new host itself; no
        // reload needed here.
        return await window.electronAPI.hosts.add(target);
      } finally {
        set({ busy: false });
      }
    },

    retryConnect: async (hostId: string) => {
      await window.electronAPI.hosts.retryConnect(hostId);
    },

    wake: async (hostId: string) => {
      await window.electronAPI.hosts.wake(hostId);
    },

    stop: async (hostId: string) => {
      await window.electronAPI.hosts.stop(hostId);
    },

    setSupervised: async (hostId: string, on: boolean) => {
      // Shown at once; a failure puts it back.
      set((s) => {
        const view = s.servers[hostId];
        return view ? { servers: { ...s.servers, [hostId]: { ...view, supervise: on } } } : {};
      });
      try {
        await window.electronAPI.hosts.setSupervised(hostId, on);
      } finally {
        void refreshServer(hostId);
      }
    },

    encryptKeys: async (hostId: string) => {
      try {
        await window.electronAPI.hosts.encryptKeys(hostId);
      } finally {
        void refreshServer(hostId);
      }
    },

    removeHost: async (hostId: string, destroy: boolean) => {
      await window.electronAPI.hosts.remove(hostId, { destroy });
      // Main's `statusChanged` drops it from `hosts`; its server view goes here.
      delete requests[hostId];
      set((s) => {
        const { [hostId]: _gone, ...servers } = s.servers;
        return { servers };
      });
    },
  };
});

/**
 * "Waking <host>…" while the router wakes a host for a write,
 * and what came of it once it is done waiting.
 */
function showWaking(hostId: string, woken: Promise<void>): void {
  const id = `host-wake-${hostId}`;
  const find = () => useHostStore.getState().hosts.find((h) => h.hostId === hostId);
  const host = find();
  const name = host ? hostName(host) : hostId;
  const waking = toast.progress(`Waking ${name}…`, { id, duration: "sticky" });
  void woken.then(() => {
    const now = find();
    if (!now || now.status === "connected" || now.status === "connecting") {
      waking.dismiss();
      return;
    }
    waking.fail(`Couldn't wake ${name}`, undefined, now.error ? { detail: now.error } : {});
  });
}

export function selectHost(
  hostId: string | null | undefined,
): (state: HostState) => HostStatusInfo | undefined {
  return (state) => state.hosts.find((h) => h.hostId === hostId);
}

// Whether a host is asleep, for the bridge router's wake-on-write.
provideHostLookups({
  hostStatus: (hostId) => useHostStore.getState().hosts.find((h) => h.hostId === hostId)?.status,
  wakeStarted: showWaking,
});
