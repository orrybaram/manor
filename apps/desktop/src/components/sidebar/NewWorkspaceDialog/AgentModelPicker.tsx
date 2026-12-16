import { useMemo } from "react";
import Bot from "lucide-react/dist/esm/icons/bot";
import Sparkles from "lucide-react/dist/esm/icons/sparkles";
import { useQuery } from "@tanstack/react-query";
import {
  AGENT_KIND_LABELS,
  agentSupportsModelFlag,
  parseAgentCommand,
} from "../../../lib/agent-model-command";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "../../ui/SearchableSelect";
import styles from "./NewWorkspaceDialog.module.css";

type AgentModelPickerProps = {
  open: boolean;
  /** Target host for discovering installed agents and available models. */
  hostId: string | undefined;
  /** Currently selected agent command (base command, without `--model`). */
  selectedAgentCommand: string;
  /** Currently selected model ID, or `""` for Default (omit `--model`). */
  selectedModel: string;
  onSelectAgent: (command: string) => void;
  onSelectModel: (modelId: string) => void;
};

/**
 * Footer-bar Agent and dynamic Model pickers for the New Workspace modal.
 * Queries the target host for installed agent CLIs and (dynamically, with zero
 * hardcoded lists) the selected agent's available models. Hides the model
 * picker cleanly when no models are discovered.
 */
export function AgentModelPicker(props: AgentModelPickerProps) {
  const {
    open,
    hostId,
    selectedAgentCommand,
    selectedModel,
    onSelectAgent,
    onSelectModel,
  } = props;

  const parsedSelected = useMemo(
    () => parseAgentCommand(selectedAgentCommand),
    [selectedAgentCommand],
  );
  const activeKind = parsedSelected.kind;

  const { data: discoveredAgents, isLoading: loadingAgents } = useQuery({
    queryKey: ["host-agents", hostId],
    queryFn: () => window.electronAPI.hosts.discoverAgents(hostId!),
    enabled: open && !!hostId,
    staleTime: 60_000,
  });

  const supportsModel = agentSupportsModelFlag(activeKind);
  const { data: discoveredModels, isLoading: loadingModels } = useQuery({
    queryKey: ["host-models", hostId, activeKind],
    queryFn: () => window.electronAPI.hosts.discoverModels(hostId!, activeKind!),
    enabled: open && !!hostId && activeKind !== null && supportsModel,
    staleTime: 120_000,
  });

  // Build agent options from installed CLIs on the target host, always keeping
  // the currently active agent/command selectable even before discovery settles
  // or when a custom non-builtin command is configured.
  const { agentOptions, agentSelectValue } = useMemo(() => {
    const discovered = discoveredAgents ?? [];
    const matched =
      activeKind !== null ? discovered.find((a) => a.kind === activeKind) : undefined;
    const opts: SearchableSelectOption[] = discovered.map((a) => ({
      value: a.command,
      label: a.name,
    }));
    if (!matched) {
      opts.unshift({
        value: parsedSelected.baseCommand,
        label:
          (activeKind !== null ? AGENT_KIND_LABELS[activeKind] : undefined) ??
          parsedSelected.baseCommand,
      });
    }
    return {
      agentOptions: opts,
      agentSelectValue: matched ? matched.command : parsedSelected.baseCommand,
    };
  }, [discoveredAgents, activeKind, parsedSelected.baseCommand]);

  const models = discoveredModels ?? [];
  const showModelLoading = supportsModel && loadingModels && !selectedModel;
  const showModelPicker =
    supportsModel && !showModelLoading && (models.length > 0 || !!selectedModel);

  const modelOptions = useMemo<SearchableSelectOption[]>(() => {
    if (!showModelPicker) return [];
    const opts: SearchableSelectOption[] = [
      { value: "", label: "Default", hint: "Use agent's default model" },
    ];
    if (selectedModel && !models.some((m) => m.id === selectedModel)) {
      opts.push({
        value: selectedModel,
        label: selectedModel,
        hint: "Configured on project",
      });
    }
    for (const m of models) {
      opts.push({
        value: m.id,
        label: m.label,
        hint: m.description,
      });
    }
    return opts;
  }, [showModelPicker, models, selectedModel]);

  const selectedModelLabel = useMemo(() => {
    if (!selectedModel) return null;
    return models.find((m) => m.id === selectedModel)?.label ?? selectedModel;
  }, [models, selectedModel]);

  return (
    <>
      <SearchableSelect
        value={agentSelectValue}
        onChange={onSelectAgent}
        options={agentOptions}
        loading={loadingAgents && agentOptions.length <= 1}
        icon={<Bot size={12} />}
        className={styles.chip}
        maxWidth={135}
        searchPlaceholder="Search agents..."
        emptyMessage="No matching agents"
        aria-label="Agent"
        data-testid="new-workspace-agent-select"
      />
      {showModelLoading && (
        <span
          className={`${styles.chip} ${styles.modelLoading}`}
          aria-live="polite"
          data-testid="new-workspace-model-loading"
        >
          <Sparkles size={12} aria-hidden />
          <span className={styles.chipDim}>Models…</span>
        </span>
      )}
      {showModelPicker && (
        <SearchableSelect
          value={selectedModel}
          onChange={onSelectModel}
          options={modelOptions}
          triggerLabel={
            selectedModelLabel ? (
              selectedModelLabel
            ) : (
              <span className={styles.chipDim}>Default</span>
            )
          }
          icon={<Sparkles size={12} />}
          className={styles.chip}
          maxWidth={165}
          listMaxHeight={240}
          searchPlaceholder="Search models..."
          emptyMessage="No matching models"
          aria-label="Model"
          data-testid="new-workspace-model-select"
        />
      )}
    </>
  );
}
