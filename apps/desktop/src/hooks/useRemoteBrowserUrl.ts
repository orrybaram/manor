import { useEffect, useRef, useState, type RefObject } from "react";
import { selectPaneUrl, useAppStore } from "../store/app-store";
import { useHostStore, selectHost } from "../store/host-store";
import { isLocalhostHttpUrl } from "../lib/hosts";
import { forwardedUrl } from "../lib/port-forward-open";
import { useHostDisplay } from "./useHostDisplay";
import { useMountEffect } from "./useMountEffect";

/** Whether two URLs point at the same host and port. */
function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return a === b;
  }
}

/** Anything with a settable `src`, so tests don't need a real `<webview>`. */
interface SrcElement {
  src: string;
}

export type ApplyNavigation = (shown: string, actual: string) => void;

export interface UseRemoteBrowserUrlOptions {
  paneId: string;
  /**
   * The remote host this pane's workspace lives on, or null for this
   * machine. A `localhost:<port>` URL for a port that host reports goes
   * through a port forward.
   */
  remoteHostId: string | null;
  initialUrl: string;
  webviewRef: RefObject<SrcElement | null>;
}

export interface UseRemoteBrowserUrlResult {
  /**
   * The webview's `src`: the first URL loaded, fixed for the pane's life. A
   * remote pane's is never the remembered box URL, which would load on this
   * machine.
   */
  src: string;
  /** Waiting on a disconnected/reconnecting host to resolve a remembered URL. */
  waiting: boolean;
  /** The host's display target, for the "Waiting for …" label. */
  hostLabel: string | null;
  /** Whether the initial load is deferred until the host resolves it. */
  deferInitialLoad: boolean;
  /** Kicks off the deferred initial load, once the webview element exists. */
  resolveInitialLoad: () => void;
  /** Loads `resolved` — remote localhost URLs go through a port forward. */
  navigate: (resolved: string) => void;
  /** A `did-navigate`/`did-navigate-in-page` handler wrapping the remote-URL remembering logic. */
  onNavigate: (e: Event, apply: ApplyNavigation) => void;
}

interface WebviewNavigateEvent extends Event {
  url: string;
  isMainFrame: boolean;
}

/**
 * Remote panes remember and show the box's own URL
 * (`localhost:<remote port>`) but load it through a port forward
 * (`127.0.0.1:<local port>`), which only exists while the host is connected
 * and whose local port may change. So a remote pane's webview `src` follows
 * the URL actually loaded, never the remembered one, and a remembered
 * loopback URL is not loaded until main has resolved it against the
 * connected host — a "waiting for host" state until then, rather than a
 * load of the same port on this machine.
 *
 * Moved out of `BrowserPane.tsx` — this hook owns every
 * bit of that bookkeeping; `BrowserPane` still owns the generic nav state
 * (URL bar, title, history, …) via the `apply` callback passed to
 * `onNavigate`.
 */
export function useRemoteBrowserUrl(
  options: UseRemoteBrowserUrlOptions,
): UseRemoteBrowserUrlResult {
  const { paneId, remoteHostId, initialUrl, webviewRef } = options;

  const remoteHostIdRef = useRef(remoteHostId);
  remoteHostIdRef.current = remoteHostId;

  const [deferInitialLoad] = useState(
    () => remoteHostId !== null && isLocalhostHttpUrl(initialUrl),
  );
  // The webview's `src` is set once, here, and never again: React rewriting
  // the attribute makes Electron load it, so a `src` that followed the page
  // turned every client-side (pushState) route change into a full reload.
  // Every later load is imperative (`wv.src = …` below, back/forward, reload).
  const [mountSrc] = useState(deferInitialLoad ? "about:blank" : initialUrl);
  /** The URL the webview actually loaded — for a remote pane, the forward's. */
  const loadedUrlRef = useRef(mountSrc);
  const [waitingForHost, setWaitingForHost] = useState(deferInitialLoad);
  const waitingForHostRef = useRef(waitingForHost);
  waitingForHostRef.current = waitingForHost;

  /** Bumped per remote resolve; a stale answer is dropped. */
  const resolveSeqRef = useRef(0);
  /** Bumped per navigation; a stale remote-URL lookup is dropped. */
  const navSeqRef = useRef(0);
  /** The `about:blank` placeholder a deferred remote tab sits on is not a page. */
  const skipBlankRef = useRef(deferInitialLoad);

  const host = useHostStore(selectHost(remoteHostId));
  const hostStatus = remoteHostId ? (host?.status ?? null) : null;
  const display = useHostDisplay(remoteHostId);
  const hostLabel = display?.target ?? null;

  /**
   * Loads `remoteUrl` — the box's own `localhost:<port>` URL — through its
   * port forward, once main has one; the pane waits for the host until
   * then. The URL bar keeps showing `remoteUrl`.
   */
  const resolveRemote = (remoteUrl: string) => {
    const hostId = remoteHostIdRef.current;
    if (!hostId) return;
    const seq = ++resolveSeqRef.current;
    setWaitingForHost(true);
    void forwardedUrl(remoteUrl, hostId, paneId).then((target) => {
      if (seq !== resolveSeqRef.current) return;
      setWaitingForHost(false);
      const wv = webviewRef.current;
      // No forward: the toast says why, and nothing loads — this machine's
      // own localhost is not the box's.
      if (!wv || !target) return;
      wv.src = target;
      loadedUrlRef.current = target;
    });
  };

  const navigate = (resolved: string) => {
    const hostId = remoteHostIdRef.current;
    if (hostId && isLocalhostHttpUrl(resolved)) {
      resolveRemote(resolved);
      return;
    }
    resolveSeqRef.current++; // a pending remote resolve is superseded
    setWaitingForHost(false);
    const wv = webviewRef.current;
    if (wv) wv.src = resolved;
    loadedUrlRef.current = resolved;
  };

  const resolveInitialLoad = () => {
    if (deferInitialLoad) resolveRemote(initialUrl);
  };

  const onNavigate = (e: Event, apply: ApplyNavigation) => {
    const nav = e as WebviewNavigateEvent;
    if (nav.isMainFrame === false) return;
    const newUrl = nav.url;
    const seq = ++navSeqRef.current;
    const hostId = remoteHostIdRef.current;
    if (!hostId) {
      apply(newUrl, newUrl);
      return;
    }
    if (newUrl === "about:blank" && skipBlankRef.current) return;
    skipBlankRef.current = false;
    loadedUrlRef.current = newUrl;
    if (!isLocalhostHttpUrl(newUrl)) {
      apply(newUrl, newUrl);
      return;
    }
    // Remember the box's URL, not the forward's: it outlives the forward.
    window.electronAPI.ports.remoteUrl(newUrl, hostId).then(
      (shown) => {
        if (seq === navSeqRef.current) apply(shown, newUrl);
      },
      () => {
        if (seq === navSeqRef.current) apply(newUrl, newUrl);
      },
    );
  };

  // A remote pane's forward dies with its host's connection, and may come
  // back on another local port: once the host is connected again, the page
  // is re-resolved and moved if its forward moved.
  const prevHostStatusRef = useRef(hostStatus);
  useEffect(() => {
    const prev = prevHostStatusRef.current;
    prevHostStatusRef.current = hostStatus;
    if (hostStatus !== "connected" || prev === "connected" || prev === null) return;
    if (waitingForHostRef.current) return; // main is already waiting on it
    const hostId = remoteHostIdRef.current;
    const remembered = selectPaneUrl(useAppStore.getState(), paneId);
    if (!hostId || !remembered || !isLocalhostHttpUrl(remembered)) return;
    const seq = ++resolveSeqRef.current;
    // Stopped by the user: a reconnect alone doesn't start it again.
    const stopped = window.electronAPI.ports.forwardStopped(remembered, hostId);
    void stopped.then((is) => (is ? null : forwardedUrl(remembered, hostId, paneId))).then((target) => {
      if (seq !== resolveSeqRef.current) return;
      const wv = webviewRef.current;
      if (!wv || !target || sameHost(target, loadedUrlRef.current)) return;
      wv.src = target;
      loadedUrlRef.current = target;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostStatus, paneId]);

  // Cancel any in-flight resolve/nav lookups on unmount.
  useMountEffect(() => {
    return () => {
      resolveSeqRef.current++;
      navSeqRef.current++;
    };
  });

  return {
    src: mountSrc,
    waiting: waitingForHost,
    hostLabel,
    deferInitialLoad,
    resolveInitialLoad,
    navigate,
    onNavigate,
  };
}
