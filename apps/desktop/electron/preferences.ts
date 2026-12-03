import fs from "node:fs";
import path from "node:path";

import type { PromptOverrides } from "../src/lib/prompts/catalog";
import type { NeedsYouKind } from "../src/lib/needs-you-filter";
import type { TrustedProgram } from "../src/lib/program-resume";
import { manorDataDir } from "./paths";

export interface AppPreferences {
  dockBadgeEnabled: boolean;
  notifyOnResponse: boolean;
  notifyOnRequiresInput: boolean;
  notifyOnPrComment: boolean;
  /**
   * Comment notifications from GitHub Apps — `github-actions`, Dependabot, CI
   * reporters. Off by default: automation talks far more than people do.
   */
  notifyOnBotPrComments: boolean;
  /** Comment notifications for comments you wrote yourself. Off by default. */
  notifyOnOwnPrComments: boolean;
  notifyOnPrApproved: boolean;
  notifyOnPrChangesRequested: boolean;
  notifyOnPrChecksFailed: boolean;
  /** The Inbox types (`src/lib/inbox.ts`). */
  notifyOnGithubReviewRequested: boolean;
  notifyOnGithubMentioned: boolean;
  notifyOnGithubAssigned: boolean;
  notifyOnGithubTeamMentioned: boolean;
  notifyOnGithubSecurityAlert: boolean;
  notifyOnLinearAssigned: boolean;
  notifyOnLinearMentioned: boolean;
  notifyOnLinearComments: boolean;
  notifyOnLinearStatusChanges: boolean;
  notifyOnLinearTriage: boolean;
  notifyOnLinearReviews: boolean;
  notifyOnLinearReactions: boolean;
  notificationSound: string | false;
  defaultEditor: string;
  editorIsTerminal: boolean;
  /** Open Source Control in a panel of its own rather than a tab of the current one. */
  diffOpensInNewPanel: boolean;
  /**
   * Desk panes with an agent open on its chat rather than its terminal, unless
   * the pane has a choice of its own. The phone always opens on the chat.
   */
  deskChatByDefault: boolean;
  /**
   * Number of days to retain non-active agents. Agents with `status !== "active"`
   * whose `completedAt` is older than this are pruned on AgentManager construction.
   * Set to 0 (or any non-positive number) to disable pruning.
   */
  agentRetentionDays: number;
  /**
   * Set the first time the prune-on-boot path actually deletes any agents.
   * Used to surface a one-time notice; never reset automatically.
   */
  agentPruneNoticeShown: boolean;
  /** The usage-stats collection kill switch. `record`/`recordMax` are no-ops when false. */
  statsEnabled: boolean;
  /** Whether the New Workspace dialog asks Jev (through the relay) for a folder. */
  folderSuggestionsEnabled: boolean;
  /** The earned title shown in the trophy room; null means the latest earned. */
  achievementTitle: string | null;
  /** Secret badge ids the user chose to reveal. */
  revealedBadges: string[];
  /** Dusty tabs and cobwebbed panels during Halloween week. */
  halloweenEffects: boolean;
  /** Terminal font family; empty means the bundled Nerd Font. */
  terminalFontFamily: string;
  /** Terminal font size in px. */
  terminalFontSize: number;
  /** File and diff editor font family; empty means the system monospace. */
  editorFontFamily: string;
  /** File and diff editor font size in px. */
  editorFontSize: number;
  /** Chat message font family; empty means the system font. */
  chatFontFamily: string;
  /** Chat message font size in px on the desk; a phone keeps its own. */
  chatFontSize: number;
  /**
   * Turn remote control on, relay and all, every time Manor opens. Written
   * only through `remoteControl.setStartOnLaunch`, which is local-only — see
   * `isSharedPreferenceKey`.
   */
  remoteControlOnLaunch: boolean;
  /** The PR card's "Delete workspace after merge" tick box, as last left. */
  deleteWorkspaceAfterMerge: boolean;
  /**
   * Workspaces to remove once their queued or auto-merging PR merges: PR URL
   * by workspace key. Here, not in one renderer's storage, so a merge queued
   * from the phone is cleaned up by the desk's poller.
   */
  mergeCleanups: Record<string, string>;
  /**
   * The prompts edited in Settings › Prompts; the rest use their defaults.
   * Written only through `preferences.setPrompt` and, on a host, the owner's
   * push — see `isSharedPreferenceKey`.
   */
  promptOverrides: PromptOverrides;
  /**
   * Settings › Terminal › Programs that resume on their own: a restored
   * pane whose resume record runs one of these resumes it without asking.
   * Written only through `preferences.setResumeTrusted` — see
   * `isSharedPreferenceKey`.
   */
  resumeTrustedPrograms: TrustedProgram[];
  /**
   * The agent command picked on Welcome's "Your agent" step (a connector's
   * default command, such as `claude` or `codex --yolo`); null until picked.
   */
  defaultAgentCommand: string | null;
  /** The kinds of item the Needs you filter leaves out of the list and the sidebar count. */
  needsYouHiddenKinds: NeedsYouKind[];
}

const DEFAULTS: AppPreferences = {
  dockBadgeEnabled: true,
  notifyOnResponse: true,
  notifyOnRequiresInput: true,
  notifyOnPrComment: true,
  notifyOnBotPrComments: false,
  notifyOnOwnPrComments: false,
  notifyOnPrApproved: true,
  notifyOnPrChangesRequested: true,
  notifyOnPrChecksFailed: true,
  notifyOnGithubReviewRequested: true,
  notifyOnGithubMentioned: true,
  notifyOnGithubAssigned: true,
  notifyOnGithubTeamMentioned: false,
  notifyOnGithubSecurityAlert: false,
  notifyOnLinearAssigned: true,
  notifyOnLinearMentioned: true,
  notifyOnLinearComments: false,
  notifyOnLinearStatusChanges: false,
  notifyOnLinearTriage: false,
  notifyOnLinearReviews: false,
  notifyOnLinearReactions: false,
  notificationSound: "Glass",
  defaultEditor: "",
  editorIsTerminal: false,
  diffOpensInNewPanel: false,
  deskChatByDefault: false,
  agentRetentionDays: 90,
  agentPruneNoticeShown: false,
  statsEnabled: true,
  folderSuggestionsEnabled: true,
  achievementTitle: null,
  revealedBadges: [],
  halloweenEffects: true,
  terminalFontFamily: "",
  terminalFontSize: 13,
  editorFontFamily: "",
  editorFontSize: 12,
  chatFontFamily: "",
  chatFontSize: 14,
  remoteControlOnLaunch: false,
  deleteWorkspaceAfterMerge: true,
  mergeCleanups: {},
  promptOverrides: {},
  resumeTrustedPrograms: [],
  defaultAgentCommand: null,
  needsYouHiddenKinds: [],
};

/**
 * Every key `AppPreferences` defines, derived from `DEFAULTS` so it can never
 * drift from the interface. Used by `POST /preferences` (`routes/system.ts`)
 * to reject an unknown key with a 400 instead of writing a field nothing
 * reads back.
 */
export const PREFERENCE_KEYS = Object.keys(DEFAULTS) as Array<
  keyof AppPreferences
>;

/** Type guard for `PREFERENCE_KEYS`, so a validated key narrows for `set`. */
export function isPreferenceKey(key: string): key is keyof AppPreferences {
  return (PREFERENCE_KEYS as string[]).includes(key);
}

/**
 * A preference the generic setters (`preferences.set`, `POST /preferences`)
 * may write. Not `remoteControlOnLaunch`: a paired device or an agent that
 * could set it would make this machine reachable again after the next
 * restart, which only the user at this computer may decide. Nor
 * `promptOverrides`: an agent that could set it could rewrite what every later
 * agent is told, and those often run with permission prompts off.
 */
export function isSharedPreferenceKey(
  key: string,
): key is Exclude<
  keyof AppPreferences,
  "remoteControlOnLaunch" | "promptOverrides" | "resumeTrustedPrograms"
> {
  return (
    isPreferenceKey(key) &&
    key !== "remoteControlOnLaunch" &&
    key !== "promptOverrides" &&
    key !== "resumeTrustedPrograms"
  );
}

export class PreferencesManager {
  private dataDir: string;
  private prefs: AppPreferences;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private changeListeners = new Set<(prefs: AppPreferences) => void>();

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? manorDataDir();
    this.prefs = this.loadState();
  }

  private prefsFilePath(): string {
    return path.join(this.dataDir, "preferences.json");
  }

  private loadState(): AppPreferences {
    try {
      const data = fs.readFileSync(this.prefsFilePath(), "utf-8");
      const parsed = JSON.parse(data) as Partial<AppPreferences> & {
        notificationSound?: unknown;
      };
      // Migration: convert legacy boolean notificationSound to string | false
      const rawSound = (parsed as Record<string, unknown>).notificationSound;
      if (rawSound === true) {
        parsed.notificationSound = "Glass";
      } else if (rawSound === false) {
        parsed.notificationSound = false;
      }
      // Migration: "tasks" became "agents"; adopt the old keys once and drop
      // them so they are not written back.
      const legacy = parsed as Record<string, unknown>;
      if (
        parsed.agentRetentionDays === undefined &&
        typeof legacy.taskRetentionDays === "number"
      ) {
        parsed.agentRetentionDays = legacy.taskRetentionDays;
      }
      if (
        parsed.agentPruneNoticeShown === undefined &&
        typeof legacy.taskPruneNoticeShown === "boolean"
      ) {
        parsed.agentPruneNoticeShown = legacy.taskPruneNoticeShown;
      }
      delete legacy.taskRetentionDays;
      delete legacy.taskPruneNoticeShown;
      // Removed with the Home harness; drop so they are not written back.
      delete legacy.homeHarness;
      delete legacy.homeCustomCommand;
      delete legacy.homeCustomInterrupt;
      return { ...DEFAULTS, ...parsed };
    } catch {
      return { ...DEFAULTS };
    }
  }

  private saveState(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => this.flush(), 500);
  }

  /**
   * Write now rather than after the debounce — for a setting whose lost
   * write matters (`remoteControlOnLaunch`: switched off, then quit at once,
   * must not come back on).
   */
  flush(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.prefsFilePath(), JSON.stringify(this.prefs, null, 2));
  }

  get<K extends keyof AppPreferences>(key: K): AppPreferences[K] {
    return this.prefs[key];
  }

  set<K extends keyof AppPreferences>(key: K, value: AppPreferences[K]): void {
    this.prefs[key] = value;
    this.saveState();
    for (const listener of this.changeListeners) {
      listener({ ...this.prefs });
    }
  }

  getAll(): AppPreferences {
    return { ...this.prefs };
  }

  onChange(callback: (prefs: AppPreferences) => void): void {
    this.changeListeners.add(callback);
  }
}
