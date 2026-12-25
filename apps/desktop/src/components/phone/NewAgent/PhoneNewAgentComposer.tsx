import ArrowUp from "lucide-react/dist/esm/icons/arrow-up";
import Bot from "lucide-react/dist/esm/icons/bot";
import Check from "lucide-react/dist/esm/icons/check";
import Cloud from "lucide-react/dist/esm/icons/cloud";
import Folder from "lucide-react/dist/esm/icons/folder";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import Laptop from "lucide-react/dist/esm/icons/laptop";
import Sparkles from "lucide-react/dist/esm/icons/sparkles";
import X from "lucide-react/dist/esm/icons/x";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from "react";
import type { AgentInfo } from "../../../electron.d";
import { useAgentDisplay } from "../../../hooks/useAgentDisplay";
import {
  useAgentModelDiscovery,
  type AgentModelDiscoveryResult,
} from "../../../hooks/useAgentModelDiscovery";
import { useAwayHosts } from "../../../hooks/useHostAway";
import { useHostDisplay, useSourcedHosts } from "../../../hooks/useHostDisplay";
import { agentChat } from "../../../lib/agent-chat";
import { composeAgentCommand, parseAgentCommand } from "../../../lib/agent-model-command";
import { canResumeAgent, resumeAgent } from "../../../lib/agent-resume";
import { greeting } from "../../../lib/greeting";
import { isRemoteHost, memberHostName } from "../../../lib/hosts";
import { newPaneId } from "../../../lib/layout/ids";
import { uploadPastedImage } from "../../../lib/paste-image-upload";
import { serverHostName, viaReachability } from "../../../bridge/server-set";
import { workspaceHostChoices } from "../../../lib/workspace-host-choices";
import type { WorkspaceKey } from "../../../lib/workspace-key";
import { useAgentStore } from "../../../store/agent-store";
import {
  selectActiveWorkspaceKey,
  useAppStore,
  type ComposerAgentPick,
} from "../../../store/app-store";
import { useHostStore, type HostStatusInfo } from "../../../store/host-store";
import { useProjectStore, type ProjectInfo } from "../../../store/project-store";
import { relativeShortThenDate } from "../../../utils/relative-time";
import { HostStateIcon } from "../../hosts/HostStateIcon";
import { Button } from "../../ui/Button/Button";
import { Checkbox } from "../../ui/Checkbox/Checkbox";
import { EmojiTextarea } from "../../ui/EmojiAutocomplete";
import { ImageAttachments } from "../../ui/ImageAttachments/ImageAttachments";
import { useImageAttachments } from "../../ui/ImageAttachments/useImageAttachments";
import { ManorLogo } from "../../ui/ManorLogo";
import chatStyles from "../ChatPane/ChatPane.module.css";
import { recentStatus, recentWorkspaceAgents } from "../phone-empty-state";
import { useViewerFirstName } from "../useViewerFirstName";
import {
  baseBranchOf,
  hostChoices,
  projectChoices,
  resolveTarget,
  seedTarget,
  selectHost,
  selectProject,
  workspaceChoices,
  type AwayHosts,
  type NewAgentTarget,
  type ResolvedTarget,
} from "./new-agent-target";
import styles from "./PhoneNewAgentComposer.module.css";
import { sendNewAgent } from "./send-new-agent";

type PhoneNewAgentComposerProps = {
  /** Opened as the "New agent" surface: shows × to go back to the workspace. */
  closable: boolean;
};

type ChoiceKind = "host" | "project" | "workspace" | "agent" | "model";

/** Chips and rows act on click; cancelling the press keeps focus (and the soft keyboard) in the textarea. */
function keepFocus(e: SyntheticEvent) {
  e.preventDefault();
}

type ShownTarget = { target: NewAgentTarget; resolved: ResolvedTarget<ProjectInfo> };

/** The first of `candidates` that still resolves. Null with no projects. */
function shownTarget(
  candidates: readonly (NewAgentTarget | null)[],
  projects: readonly ProjectInfo[],
): ShownTarget | null {
  for (const target of candidates) {
    const resolved = target && resolveTarget(target, projects);
    if (target && resolved) return { target, resolved };
  }
  return null;
}

/** The hosts of `projects` no agent can start on now. */
function useAwayProjectHosts(projects: readonly ProjectInfo[]): AwayHosts {
  return useAwayHosts(useMemo(() => projects.map((p) => p.hostId), [projects]));
}

/**
 * Whether a send to `hostId` can't go through now. An asleep host is away, so
 * it isn't offered, but a send to one already shown wakes it, as long as
 * whoever would wake it can be reached.
 */
function isBlocked(hostId: string, away: AwayHosts, hosts: readonly HostStatusInfo[]): boolean {
  if (!away.has(hostId)) return false;
  const asleep = hosts.find((h) => h.hostId === hostId)?.status === "sleeping";
  return !asleep || viaReachability(hostId) === "unreachable";
}

/**
 * What the composer shows until the user picks a target. The "New agent"
 * surface starts on a main checkout, an empty workspace's screen on that
 * workspace; either starts on an available host instead when that one's is
 * away, and only stays there when none is up.
 */
function defaultTarget(params: {
  closable: boolean;
  projects: readonly ProjectInfo[];
  activeKey: WorkspaceKey | null;
  hosts: readonly HostStatusInfo[];
  away: AwayHosts;
}): NewAgentTarget | null {
  const { closable, projects, activeKey, hosts, away } = params;

  if (closable) return seedTarget(projects, activeKey, hosts, "main", away);
  const own = seedTarget(projects, activeKey, hosts, "active");
  const ownHost = own && resolveTarget(own, projects)?.hostId;
  if (!ownHost || !isBlocked(ownHost, away, hosts)) return own;
  return seedTarget(projects, activeKey, hosts, "active", away);
}

/**
 * The phone's new-agent composer: a chat that hasn't started
 * yet, whose first message is the agent's prompt. Chips above the field pick
 * where it runs (host, project, workspace, or a new worktree off it) and which
 * agent + AI model to launch; the greeting, placeholder, and recents rail
 * follow that choice, and nothing launches until the message is sent.
 *
 * Shown as the "New agent" surface (`closable`) and as an empty workspace.
 */
export function PhoneNewAgentComposer(props: PhoneNewAgentComposerProps) {
  const { closable } = props;

  const projects = useProjectStore((s) => s.projects);
  const hosts = useSourcedHosts();
  const away = useAwayProjectHosts(projects);
  const activeKey = useAppStore(selectActiveWorkspaceKey);
  const draft = useAppStore((s) => s.composerDraft);
  const setComposerDraft = useAppStore((s) => s.setComposerDraft);
  const closeComposer = useAppStore((s) => s.closeComposer);

  // Which target the composer shows: the one the user picked, until then (or
  // once it went stale) a default. The "New agent" surface defaults to the
  // active project's main and keeps its pick in the draft, across close and
  // reopen. The empty-workspace screen belongs to one workspace (its wrapper
  // remounts it per workspace), so it defaults there and its pick is its own.
  const [localPick, setLocalPick] = useState<NewAgentTarget | null>(null);
  const [localAgentPick, setLocalAgentPick] = useState<ComposerAgentPick | null>(null);
  const picked = closable ? draft.target : localPick;
  const setPicked = (next: NewAgentTarget) => {
    if (closable) setComposerDraft({ target: next });
    else setLocalPick(next);
  };
  const rawAgentPick = closable ? (draft.agentPick ?? null) : localAgentPick;
  const setAgentPick = (next: ComposerAgentPick | null) => {
    if (closable) setComposerDraft({ agentPick: next });
    else setLocalAgentPick(next);
  };
  // The default follows which hosts are up only while the message is empty: a
  // host dropping under a started one must not send it to another machine.
  const [kept, setKept] = useState<NewAgentTarget | null>(null);
  const shown = shownTarget(
    [picked, kept, defaultTarget({ closable, projects, activeKey, hosts, away })],
    projects,
  );

  // Scoped to the active project-host so switching projects or hosts (or a
  // stale target re-seeding) drops any override from the previous project.
  const activeProjectId = shown?.resolved.project.id ?? null;
  const activeAgentPick =
    rawAgentPick && activeProjectId && rawAgentPick.projectId === activeProjectId
      ? rawAgentPick
      : null;

  const parsedProjectAgent = useMemo(
    () => parseAgentCommand(shown?.resolved.project.agentCommand),
    [shown?.resolved.project.agentCommand],
  );
  const effectiveAgentBase = activeAgentPick?.command ?? parsedProjectAgent.baseCommand;
  const effectiveModel = activeAgentPick?.model ?? parsedProjectAgent.model ?? "";

  const discovery = useAgentModelDiscovery({
    enabled: shown !== null,
    hostId: shown?.resolved.hostId,
    selectedAgentCommand: effectiveAgentBase,
    selectedModel: effectiveModel,
  });
  const agentName = agentChat(discovery.activeKind).name;

  const [open, setOpen] = useState<ChoiceKind | null>(null);
  const openChoice = open === "model" && !discovery.showModelPicker ? null : open;

  const pick = (next: NewAgentTarget) => {
    if (next.projectId !== shown?.target.projectId) {
      setAgentPick(null);
    }
    setPicked(next);
    setOpen(null);
  };

  const handleSelectAgent = (nextCommand: string) => {
    if (!shown) return;
    const prevKind = parseAgentCommand(effectiveAgentBase).kind;
    const nextKind = parseAgentCommand(nextCommand).kind;
    setAgentPick({
      projectId: shown.resolved.project.id,
      command: nextCommand,
      // Never carry one agent's model ID across to a different agent.
      model: nextKind !== prevKind ? "" : effectiveModel,
    });
    setOpen(null);
  };

  const handleSelectModel = (nextModel: string) => {
    if (!shown) return;
    setAgentPick({
      projectId: shown.resolved.project.id,
      command: activeAgentPick?.command ?? null,
      model: nextModel,
    });
    setOpen(null);
  };

  // Images go to the target's host before the agent has a pane, so they
  // upload under an id no layout holds, routed by host instead.
  const [uploadPaneId] = useState(newPaneId);
  const [error, setError] = useState<string | null>(null);
  const hostId = shown?.resolved.hostId;
  const images = useImageAttachments({
    upload: (file, signal) => uploadPastedImage(uploadPaneId, file, { hostId, signal }),
    target: hostId,
    setError,
    buttonClassName: chatStyles.composerAttach,
  });

  // Set while rendering: once when the message is started, once when it's gone.
  const started = draft.text.trim().length > 0 || images.hasImages || activeAgentPick !== null;
  const nextKept = started ? (shown?.target ?? null) : null;
  if (nextKept !== kept) setKept(nextKept);

  const awayHost =
    hostId !== undefined && isBlocked(hostId, away, hosts)
      ? (serverHostName(hostId) ?? memberHostName(hostId, hosts))
      : null;

  const canSend =
    (draft.text.trim().length > 0 || images.hasImages) &&
    shown !== null &&
    awayHost === null &&
    !images.uploading;
  const submit = () => {
    if (!canSend) return;
    const composedCommand = composeAgentCommand({
      currentCommand: shown.resolved.project.agentCommand,
      selectedAgentCommand: effectiveAgentBase,
      model: effectiveModel || null,
    });
    const agentCommand =
      activeAgentPick !== null && composedCommand !== parsedProjectAgent.effectiveCommand
        ? composedCommand
        : undefined;
    const { message, sent } = images.takeMessage(draft.text);
    if (agentCommand !== undefined) sendNewAgent(message, shown.target, { agentCommand });
    else sendNewAgent(message, shown.target);
    sent();
  };

  return (
    <div className={styles.root} data-testid="phone-empty-workspace">
      {closable && (
        <Button
          variant="ghost"
          size="sm"
          className={styles.close}
          aria-label="Close"
          onClick={closeComposer}
          data-testid="phone-composer-close"
        >
          <X size={18} />
        </Button>
      )}
      <div className={styles.body}>
        <div className={styles.mark}>
          <div className={styles.glow} aria-hidden="true" />
          <div className={styles.logo}>
            <ManorLogo />
          </div>
        </div>
        <Greeting
          resolved={shown?.resolved ?? null}
          newWorktree={shown?.target.newWorktree ?? false}
          agentName={agentName}
        />
      </div>
      {shown && awayHost === null && (
        <RecentAgents
          workspacePath={shown.resolved.workspace.path}
          hostId={shown.resolved.hostId}
          asleep={hosts.find((h) => h.hostId === hostId)?.status === "sleeping"}
          setError={setError}
        />
      )}
      <div
        className={chatStyles.composer}
        data-keyboard-lift
        onKeyDown={(e) => {
          if (e.key === "Escape" && openChoice) {
            e.preventDefault();
            setOpen(null);
          }
        }}
      >
        {shown && openChoice && (
          <TargetChoices
            kind={openChoice}
            target={shown.target}
            resolved={shown.resolved}
            away={away}
            discovery={discovery}
            selectedModel={effectiveModel}
            onPick={pick}
            onSelectAgent={handleSelectAgent}
            onSelectModel={handleSelectModel}
            onDismiss={() => setOpen(null)}
          />
        )}
        {shown && (
          <TargetChips
            target={shown.target}
            resolved={shown.resolved}
            discovery={discovery}
            onOpen={(kind) => setOpen((current) => (current === kind ? null : kind))}
            onToggleWorktree={() => setPicked({ ...shown.target, newWorktree: !shown.target.newWorktree })}
          />
        )}
        {awayHost !== null && (
          <div className={styles.hostAway} role="status" data-testid="phone-composer-host-away">
            {awayHost} isn't connected. Pick another host or project, or wait for it.
          </div>
        )}
        {error && <div className={chatStyles.composerError}>{error}</div>}
        <div className={chatStyles.composerField} {...(shown ? images.dropProps : {})}>
          <ImageAttachments
            attachments={images.attachments}
            onRemove={images.remove}
            className={chatStyles.composerImages}
          />
          {shown && images.attachButton}
          <EmojiTextarea
            className={chatStyles.composerInput}
            value={draft.text}
            rows={1}
            placeholder={shown ? `Ask ${agentName}…` : "Ask an agent…"}
            aria-label="First message for a new agent"
            data-testid="phone-empty-composer-input"
            onChange={(e) => setComposerDraft({ text: e.target.value })}
            onPaste={shown ? images.pasteImage : undefined}
            onKeyDown={(e) => {
              // As in the chat: ⌘/Ctrl+Enter sends, a plain Enter is a new line.
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <Button
            variant="primary"
            className={chatStyles.composerButton}
            aria-label="Start agent"
            disabled={!canSend}
            onClick={submit}
            data-testid="phone-empty-send"
          >
            <ArrowUp size={16} strokeWidth={2.5} />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** "Good evening" and where the new agent will run. */
function Greeting(props: {
  resolved: ResolvedTarget<ProjectInfo> | null;
  newWorktree: boolean;
  agentName: string;
}) {
  const { resolved, newWorktree, agentName } = props;

  // Read once per mount: the screen is short-lived, and a greeting that
  // flips mid-read is worse than one an hour stale.
  const [hello] = useState(() => greeting(Date.now()));
  const firstName = useViewerFirstName();

  return (
    <div className={styles.greeting}>
      <h1 className={styles.headline}>{firstName ? `${hello}, ${firstName}` : hello}</h1>
      <p className={styles.subline} data-testid="phone-composer-subline">
        {resolved ? (
          <TargetSentence resolved={resolved} newWorktree={newWorktree} agentName={agentName} />
        ) : (
          "Add a project to start an agent."
        )}
      </p>
    </div>
  );
}

function TargetSentence(props: {
  resolved: ResolvedTarget<ProjectInfo>;
  newWorktree: boolean;
  agentName: string;
}) {
  const { resolved, newWorktree, agentName } = props;

  const { project, workspace } = resolved;
  const branch = workspace.branch;
  if (newWorktree) {
    const base = baseBranchOf(resolved);
    return (
      <>
        {agentName} will start a new worktree off{" "}
        {base ? <span className={styles.branch}>{base}</span> : "the default branch"}. What's on your mind?
      </>
    );
  }
  // Main is named for its project ("homebook on main"); a workspace for itself.
  const name = workspace.isMain ? project.name : workspace.label || branch;
  return (
    <>
      {agentName} is ready in <span className={styles.workspaceName}>{name}</span>
      {branch && branch !== name ? (
        <>
          {" "}on <span className={styles.branch}>{branch}</span>
        </>
      ) : null}
      . What's on your mind?
    </>
  );
}

/** This machine's laptop, or a remote host's cloud in its current state. */
function HostGlyph(props: { hostId: string }) {
  const { hostId } = props;

  const display = useHostDisplay(hostId);
  if (!isRemoteHost(hostId)) return <Laptop size={14} aria-hidden />;
  return display ? <HostStateIcon display={display} size={14} /> : <Cloud size={14} aria-hidden />;
}

type TargetChipsProps = {
  target: NewAgentTarget;
  resolved: ResolvedTarget<ProjectInfo>;
  discovery: AgentModelDiscoveryResult;
  onOpen: (kind: ChoiceKind) => void;
  onToggleWorktree: () => void;
};

/**
 * Two compact rows above the field:
 * - Target: `[host?] [📁 project] [⑂ workspace │ ☐ worktree]`
 * - Agent & model: `[🤖 agent │ ✨ model]` (model hidden when the agent has none)
 */
function TargetChips(props: TargetChipsProps) {
  const { target, resolved, discovery, onOpen, onToggleWorktree } = props;

  const projects = useProjectStore((s) => s.projects);
  const hosts = useHostStore((s) => s.hosts);
  const { project, workspace } = resolved;
  const showHost = workspaceHostChoices(project, projects, hosts) !== null;
  const hostName = serverHostName(project.hostId) ?? memberHostName(project.hostId, hosts);
  const projectName = project.group?.name ?? project.name;
  const hasModelSlot = discovery.showModelLoading || discovery.showModelPicker;

  return (
    <div className={styles.chipRows} data-testid="phone-target-chips">
      <div className={styles.chips}>
        {showHost && (
          <Button
            variant="ghost"
            className={styles.chip}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => onOpen("host")}
            aria-label={`Host: ${hostName}`}
            data-testid="phone-target-host"
          >
            <HostGlyph hostId={project.hostId} />
            <span className={styles.chipLabel}>{hostName}</span>
          </Button>
        )}
        <Button
          variant="ghost"
          className={styles.chip}
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          onClick={() => onOpen("project")}
          aria-label={`Project: ${projectName}`}
          data-testid="phone-target-project"
        >
          <Folder size={14} aria-hidden />
          <span className={styles.chipLabel}>{projectName}</span>
        </Button>
        <span className={styles.chipGroup}>
          <Button
            variant="ghost"
            className={`${styles.chip} ${styles.chipPart}`}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => onOpen("workspace")}
            aria-label={`Workspace: ${workspace.label || workspace.branch}`}
            data-testid="phone-target-workspace"
          >
            <GitBranch size={14} aria-hidden />
            <span className={styles.chipLabel}>{workspace.label || workspace.branch}</span>
          </Button>
          <span className={styles.divider} aria-hidden />
          <label className={styles.worktree} onPointerDown={keepFocus} onMouseDown={keepFocus}>
            <Checkbox
              size="md"
              checked={target.newWorktree}
              onCheckedChange={onToggleWorktree}
              data-testid="phone-target-worktree"
            />
            worktree
          </label>
        </span>
      </div>
      <div className={styles.chips}>
        <span className={styles.chipGroup}>
          <Button
            variant="ghost"
            className={hasModelSlot ? `${styles.chip} ${styles.chipPart}` : styles.chip}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => onOpen("agent")}
            aria-label={`Agent: ${discovery.selectedAgentLabel}`}
            data-testid="phone-target-agent"
          >
            <Bot size={14} aria-hidden />
            <span className={styles.chipLabel}>{discovery.selectedAgentLabel}</span>
          </Button>
          {hasModelSlot && (
            <>
              <span className={styles.divider} aria-hidden />
              {discovery.showModelLoading ? (
                <span
                  className={`${styles.chip} ${styles.chipPartEnd} ${styles.modelLoading}`}
                  aria-live="polite"
                  data-testid="phone-target-model-loading"
                >
                  <Sparkles size={13} aria-hidden />
                  <span className={styles.chipDim}>Models…</span>
                </span>
              ) : (
                <Button
                  variant="ghost"
                  className={`${styles.chip} ${styles.chipPartEnd}`}
                  onPointerDown={keepFocus}
                  onMouseDown={keepFocus}
                  onClick={() => onOpen("model")}
                  aria-label={`Model: ${discovery.selectedModelLabel ?? "Default"}`}
                  data-testid="phone-target-model"
                >
                  <Sparkles size={13} aria-hidden />
                  <span
                    className={`${styles.chipLabel} ${discovery.selectedModelLabel ? "" : styles.chipDim}`}
                  >
                    {discovery.selectedModelLabel ?? "Default"}
                  </span>
                </Button>
              )}
            </>
          )}
        </span>
      </div>
    </div>
  );
}

type ChoiceRow = {
  key: string;
  label: string;
  description?: string | null;
  leading?: ReactNode;
  checked: boolean;
  onSelect: () => void;
};

type TargetChoicesProps = {
  kind: ChoiceKind;
  target: NewAgentTarget;
  resolved: ResolvedTarget<ProjectInfo>;
  away: AwayHosts;
  discovery: AgentModelDiscoveryResult;
  selectedModel: string;
  onPick: (next: NewAgentTarget) => void;
  onSelectAgent: (command: string) => void;
  onSelectModel: (modelId: string) => void;
  onDismiss: () => void;
};

const CHOICE_HEADINGS: Record<ChoiceKind, string> = {
  host: "Run on",
  project: "Project",
  workspace: "Workspace",
  agent: "Agent",
  model: "Model",
};

function colorDotStyle(color: string | null): CSSProperties | undefined {
  return color ? { background: `var(--${color})` } : undefined;
}

/** The rows of `kind`'s choice list, each with the action picking it runs. */
function choiceRows(params: {
  kind: ChoiceKind;
  target: NewAgentTarget;
  resolved: ResolvedTarget<ProjectInfo>;
  projects: readonly ProjectInfo[];
  hosts: readonly HostStatusInfo[];
  /** `hosts` as this page sees them (`useSourcedHosts`). */
  sourcedHosts: readonly HostStatusInfo[];
  /** The hosts left out of the choices. */
  away: AwayHosts;
  discovery: AgentModelDiscoveryResult;
  selectedModel: string;
  onPick: (next: NewAgentTarget) => void;
  onSelectAgent: (command: string) => void;
  onSelectModel: (modelId: string) => void;
}): ChoiceRow[] {
  const {
    kind,
    target,
    resolved,
    projects,
    hosts,
    sourcedHosts,
    away,
    discovery,
    selectedModel,
    onPick,
    onSelectAgent,
    onSelectModel,
  } = params;

  if (kind === "agent") {
    return discovery.agentOptions.map((option) => ({
      key: option.value,
      label: option.label,
      leading: <Bot size={14} aria-hidden />,
      checked: option.value === discovery.agentSelectValue,
      onSelect: () => onSelectAgent(option.value),
    }));
  }
  if (kind === "model") {
    return discovery.modelOptions.map((option) => ({
      key: option.value || "__default__",
      label: option.label,
      description: option.description ?? null,
      leading: <Sparkles size={13} aria-hidden />,
      checked: option.value === selectedModel,
      onSelect: () => onSelectModel(option.value),
    }));
  }
  if (kind === "host") {
    return hostChoices(resolved.project, projects, away).map((member) => ({
      key: member.id,
      label: serverHostName(member.hostId) ?? memberHostName(member.hostId, hosts),
      leading: <HostGlyph hostId={member.hostId} />,
      checked: member.id === target.projectId,
      onSelect: () => onPick(selectHost(target, member.id, projects)),
    }));
  }
  if (kind === "project") {
    const groupId = resolved.project.group?.id;
    return projectChoices(projects, away).map((choice) => ({
      key: choice.id,
      label: choice.name,
      leading: <span className={styles.dot} style={colorDotStyle(choice.color)} aria-hidden />,
      checked: choice.isGroup ? choice.id === groupId : choice.id === target.projectId,
      onSelect: () => onPick(selectProject(target, choice.id, projects, sourcedHosts, away)),
    }));
  }
  return workspaceChoices(target, projects).map((choice) => ({
    key: choice.path,
    label: choice.label || choice.branch,
    description: choice.label && choice.branch && choice.branch !== choice.label ? choice.branch : null,
    checked: choice.path === target.workspacePath,
    onSelect: () => onPick({ ...target, workspacePath: choice.path }),
  }));
}

/**
 * A chip's choices, drawn above the composer like `CommandChoiceSheet`: focus
 * stays in the textarea, and a tap outside (or Escape) dismisses it.
 */
function TargetChoices(props: TargetChoicesProps) {
  const {
    kind,
    target,
    resolved,
    away,
    discovery,
    selectedModel,
    onPick,
    onSelectAgent,
    onSelectModel,
    onDismiss,
  } = props;

  const projects = useProjectStore((s) => s.projects);
  const hosts = useHostStore((s) => s.hosts);
  const sourcedHosts = useSourcedHosts();

  const rows = choiceRows({
    kind,
    target,
    resolved,
    projects,
    hosts,
    sourcedHosts,
    away,
    discovery,
    selectedModel,
    onPick,
    onSelectAgent,
    onSelectModel,
  });

  return (
    <>
      <div className={chatStyles.choiceBackdrop} onPointerDown={onDismiss} aria-hidden />
      <div className={chatStyles.slashMenu} data-testid="phone-target-choices">
        <div className={`${chatStyles.choiceHeader} ${styles.choiceHeader}`}>{CHOICE_HEADINGS[kind]}</div>
        <div className={chatStyles.slashMenuList} role="listbox" aria-label={CHOICE_HEADINGS[kind]}>
          {rows.length === 0 && (
            <div className={styles.noChoices}>
              {kind === "host" ? "No host is connected." : "No project is on a connected host."}
            </div>
          )}
          {rows.map((row) => (
            <Button
              key={row.key}
              variant="ghost"
              role="option"
              aria-selected={row.checked}
              tabIndex={-1}
              className={`${chatStyles.slashItem} ${row.checked ? chatStyles.slashItemSelected : ""}`}
              data-testid="phone-target-choice"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={row.onSelect}
            >
              <span className={chatStyles.slashItemHead}>
                {row.leading}
                <span className={`${chatStyles.choiceLabel} ${styles.choiceLabel}`}>{row.label}</span>
                {row.checked && <Check size={14} className={styles.check} aria-hidden />}
              </span>
              {row.description && (
                <span className={`${chatStyles.slashItemDescription} ${styles.choiceDescription}`}>
                  {row.description}
                </span>
              )}
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}

/**
 * Those of `agents` a tap would open; none until that is known. An `asleep`
 * host isn't asked, since asking would wake it: a tap does, so all are offered.
 */
function useResumable(agents: AgentInfo[], asleep: boolean): AgentInfo[] {
  const { data: ids } = useQuery({
    queryKey: ["resumable-agents", agents.map((a) => [a.id, a.status, a.paneId])],
    queryFn: async () => {
      const can = await Promise.all(agents.map(canResumeAgent));
      return agents.filter((_, i) => can[i]).map((a) => a.id);
    },
    enabled: !asleep && agents.length > 0,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  return asleep ? agents : agents.filter((a) => ids?.includes(a.id));
}

/** The target workspace's past agents that can be opened, newest first, as a sideways-scrolling rail. */
function RecentAgents(props: {
  workspacePath: string;
  hostId: string;
  asleep: boolean;
  setError: (message: string | null) => void;
}) {
  const { workspacePath, hostId, asleep, setError } = props;

  const agents = useAgentStore((s) => s.agents);
  const past = useMemo(
    () => recentWorkspaceAgents(agents, workspacePath, hostId),
    [agents, workspacePath, hostId],
  );
  const recents = useResumable(past, asleep);

  if (recents.length === 0) return null;

  return (
    <section className={styles.recents} aria-labelledby="phone-recents-heading">
      <h2 id="phone-recents-heading" className={styles.recentsHeading}>
        Jump back in
      </h2>
      <div className={styles.rail} data-testid="phone-recent-agents">
        {recents.map((agent) => (
          <RecentAgentCard key={agent.id} agent={agent} setError={setError} />
        ))}
      </div>
    </section>
  );
}

function RecentAgentCard(props: { agent: AgentInfo; setError: (message: string | null) => void }) {
  const { agent, setError } = props;

  const { title } = useAgentDisplay(agent);
  const { label, tone } = recentStatus(agent);
  const when = relativeShortThenDate(Date.parse(agent.updatedAt));

  // Resuming may first wake the agent's host; and the phone shows no toasts,
  // so what went wrong is said here.
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    setError(null);
    try {
      setError(await resumeAgent(agent));
    } finally {
      setOpening(false);
    }
  };

  return (
    <Button
      variant="ghost"
      className={styles.card}
      disabled={opening}
      data-tone={tone}
      onClick={() => void open()}
      data-testid="phone-recent-agent"
    >
      <span className={styles.cardTitle}>{title}</span>
      <span className={styles.cardStatus}>
        <span className={styles.cardDot} aria-hidden="true" />
        {opening ? "Opening…" : `${label} · ${when}`}
      </span>
    </Button>
  );
}
