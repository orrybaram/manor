import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AGENT_KIND_LABELS,
  agentSupportsModelFlag,
  parseAgentCommand,
} from "../lib/agent-model-command";

const NO_MODELS = [] as const;

export interface AgentChoiceOption {
  value: string;
  label: string;
}

export interface ModelChoiceOption {
  value: string;
  label: string;
  description?: string;
}

export interface UseAgentModelDiscoveryParams {
  /** Whether discovery queries should run right now. */
  enabled: boolean;
  /** Target host for discovering installed agents and available models. */
  hostId: string | undefined;
  /** Currently selected agent command (base command, without `--model`). */
  selectedAgentCommand: string;
  /** Currently selected model ID, or `""` for Default (omit `--model`). */
  selectedModel: string;
}

export interface AgentModelDiscoveryResult {
  /** Parsed selected agent command (`kind`, `baseCommand`, etc.). */
  activeKind: string | null;
  /** Installed CLIs on the host, always including the active command. */
  agentOptions: AgentChoiceOption[];
  /** Value matching the active option in `agentOptions`. */
  agentSelectValue: string;
  /** Display label for the active agent chip. */
  selectedAgentLabel: string;
  /** True while agents are still being discovered and only the fallback exists. */
  loadingAgents: boolean;
  /** True while models are loading for a model-capable agent with no model chosen yet. */
  showModelLoading: boolean;
  /** True when the model picker should be rendered. */
  showModelPicker: boolean;
  /** Available model options (Default first, then configured custom model if any, then discovered). */
  modelOptions: ModelChoiceOption[];
  /** Display label for the selected model, or null when Default is active. */
  selectedModelLabel: string | null;
}

/**
 * Shared React Query discovery + option shaping for host-installed agents and
 * dynamic per-agent models. Used by both the desktop New Workspace modal and
 * the phone New Agent composer so both share one cache and identical fallback
 * rules (zero hardcoded model lists).
 */
export function useAgentModelDiscovery(
  params: UseAgentModelDiscoveryParams,
): AgentModelDiscoveryResult {
  const { enabled, hostId, selectedAgentCommand, selectedModel } = params;

  const parsedSelected = useMemo(
    () => parseAgentCommand(selectedAgentCommand),
    [selectedAgentCommand],
  );
  const activeKind = parsedSelected.kind;

  const { data: discoveredAgents, isLoading: loadingAgents } = useQuery({
    queryKey: ["host-agents", hostId],
    queryFn: () => window.electronAPI.hosts.discoverAgents(hostId!),
    enabled: enabled && !!hostId,
    staleTime: 60_000,
  });

  const supportsModel = agentSupportsModelFlag(activeKind);
  const { data: discoveredModels, isLoading: loadingModels } = useQuery({
    queryKey: ["host-models", hostId, activeKind],
    queryFn: () => window.electronAPI.hosts.discoverModels(hostId!, activeKind!),
    enabled: enabled && !!hostId && activeKind !== null && supportsModel,
    staleTime: 120_000,
  });

  const { agentOptions, agentSelectValue, selectedAgentLabel } = useMemo(() => {
    const discovered = discoveredAgents ?? [];
    const matched =
      activeKind !== null ? discovered.find((a) => a.kind === activeKind) : undefined;
    const opts: AgentChoiceOption[] = discovered.map((a) => ({
      value: a.command,
      label: a.name,
    }));
    const fallbackLabel =
      (activeKind !== null ? AGENT_KIND_LABELS[activeKind] : undefined) ??
      parsedSelected.baseCommand;
    if (!matched) {
      opts.unshift({
        value: parsedSelected.baseCommand,
        label: fallbackLabel,
      });
    }
    return {
      agentOptions: opts,
      agentSelectValue: matched ? matched.command : parsedSelected.baseCommand,
      selectedAgentLabel: matched ? matched.name : fallbackLabel,
    };
  }, [discoveredAgents, activeKind, parsedSelected.baseCommand]);

  const models = discoveredModels ?? NO_MODELS;
  const showModelLoading = supportsModel && loadingModels && !selectedModel;
  const showModelPicker =
    supportsModel && !showModelLoading && (models.length > 0 || !!selectedModel);

  const modelOptions = useMemo<ModelChoiceOption[]>(() => {
    if (!showModelPicker) return [];
    const opts: ModelChoiceOption[] = [
      { value: "", label: "Default", description: "Use agent's default model" },
    ];
    if (selectedModel && !models.some((m) => m.id === selectedModel)) {
      opts.push({
        value: selectedModel,
        label: selectedModel,
        description: "Configured on project",
      });
    }
    for (const m of models) {
      opts.push({
        value: m.id,
        label: m.label,
        description: m.description,
      });
    }
    return opts;
  }, [showModelPicker, models, selectedModel]);

  const selectedModelLabel = useMemo(() => {
    if (!selectedModel) return null;
    return models.find((m) => m.id === selectedModel)?.label ?? selectedModel;
  }, [models, selectedModel]);

  return {
    activeKind,
    agentOptions,
    agentSelectValue,
    selectedAgentLabel,
    loadingAgents,
    showModelLoading,
    showModelPicker,
    modelOptions,
    selectedModelLabel,
  };
}
