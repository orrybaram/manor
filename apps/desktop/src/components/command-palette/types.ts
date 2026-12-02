import type { ReactNode } from "react";
import type { SettingsPageId } from "../settings/SettingsModal/SettingsModal";

export interface CommandItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  keywords?: string[];
  group?: string;
  isActive?: boolean;
  suffix?: ReactNode;
  action: () => void;
}

export interface CategoryConfig {
  id: string;
  heading: string;
  visible: boolean;
  items: CommandItem[];
}

/** Where the palette was opened from: keyboard/menu shortcut vs. the sidebar Search row. */
export type PaletteOrigin = "shortcut" | "search";

export interface CommandPaletteProps {
  open: boolean;
  /** "Run Manor setup…"; absent where it can't run (the web app, first run's Welcome). */
  onRunSetup?: () => void;
  /** Defaults to "shortcut". */
  origin?: PaletteOrigin;
  onClose: () => void;
  onOpenSettings?: (page?: SettingsPageId) => void;
  onNewWorkspace?: (opts?: {
    projectId?: string;
    name?: string;
    branch?: string;
    /** A branch to check out as it is, instead of making `branch`. */
    existingBranch?: string;
    agentPrompt?: string;
    linkedIssue?: import("../../store/project-store").LinkedIssue;
  }) => void;
  onResumeAgent: (agent: import("../../electron.d").AgentInfo) => void;
  onViewAllAgents: () => void;
  onNewAgent: () => void;
  /** Run a command-table command (`lib/commands.ts`) through `App`'s map. */
  onRunCommand: (commandId: string, args?: Record<string, unknown>) => void;
  initialView?: PaletteView;
}

export type PaletteView =
  | "root"
  | "task-detail"
  | "processes"
  | "stats";
