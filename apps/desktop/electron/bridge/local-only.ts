/**
 * The methods a paired device may not call, however `full` its tier.
 *
 * The tables in `./handlers/` flag each of these `localOnly`, and that flag is
 * what dispatch reads. This list is the same fact for the browser, which may
 * not import the tables: `src/bridge/unavailable.ts` reads it to answer every
 * one of them without a round trip or leave it to the host's refusal on
 * purpose. `surface.ts` fails the build if the flags and this list disagree,
 * or if a method here has no browser answer. Which is why this file imports
 * nothing: it is read from the main process and from a browser bundle, the
 * same as `./types.ts`.
 *
 * Two reasons put a method here. Most name a resource only the machine has —
 * a prewarmed session, the desk's viewport file, a window. Others — the
 * `remoteControl.*` entries and the `hosts.*` ones that pair, revoke or re-key
 * a host's devices — are a key, or the lock it turns, and they are the entries
 * whose absence would be a security bug rather than a wrong answer.
 */
export const LOCAL_ONLY_METHODS = [
  "pty.consumePrewarmed",
  "pty.updatePrewarmCwd",
  "viewport.load",
  "viewport.save",
  "appCommands.result",
  "keybindings.set",
  "keybindings.reset",
  "keybindings.resetAll",
  "keybindings.runInMainWindow",
  "remoteControl.setEnabled",
  "remoteControl.pair",
  "remoteControl.reissue",
  "remoteControl.revoke",
  "remoteControl.startRelay",
  "remoteControl.stopRelay",
  "remoteControl.setStartOnLaunch",
  "remoteControl.resetRelayAddress",
  "linear.connect",
  "hosts.serverStatus",
  "hosts.pairDevice",
  "hosts.revokeDevice",
  "hosts.resetPairingKeys",
  "hosts.setLinearOnHost",
  "hosts.setLinkPhones",
  "hosts.setOpenUrls",
  "hosts.answerOpenUrl",
  "hosts.stop",
  "hosts.addRecipeHost",
  "hosts.createRecipe",
  "hosts.listTemplates",
  "hosts.checkTemplate",
  "hosts.runTemplateFix",
  "hosts.setSupervised",
  "hosts.encryptKeys",
  "hosts.createCustomRecipe",
  "hosts.remove",
  "hosts.projectsOnHost",
  "hostProfiles.list",
  "hostProfiles.save",
  "hostProfiles.remove",
  "hostProfiles.setSignIn",
  "hostProfiles.removeSignIn",
  "hostProfiles.restartPods",
  "projects.openInNewHost",
  "firstRun.facts",
  "firstRun.setupBrief",
] as const;

export type LocalOnlyMethod = (typeof LOCAL_ONLY_METHODS)[number];
