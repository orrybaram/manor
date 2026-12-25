/**
 * What the relay's launcher page (`/app/`, in `apps/relay/src/launcher.ts`)
 * and the web app agree on. Dependency-free: the Worker bundles it.
 */

/**
 * `localStorage`, on the relay origin: the web app version that last stayed
 * with its host after a hello. Written by the web app, read by the launcher.
 */
export const LAUNCH_VERSION_KEY = "manor.web.launchVersion";
