import { useMemo } from "react";
import Bot from "lucide-react/dist/esm/icons/bot";
import Sparkles from "lucide-react/dist/esm/icons/sparkles";
import { useAgentModelDiscovery } from "../../../hooks/useAgentModelDiscovery";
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

  const {
    agentOptions,
    agentSelectValue,
    loadingAgents,
    showModelLoading,
    showModelPicker,
    modelOptions: rawModelOptions,
    selectedModelLabel,
  } = useAgentModelDiscovery({
    enabled: open,
    hostId,
    selectedAgentCommand,
    selectedModel,
  });

  const modelOptions = useMemo<SearchableSelectOption[]>(
    () =>
      rawModelOptions.map((m) => ({
        value: m.value,
        label: m.label,
        hint: m.description,
      })),
    [rawModelOptions],
  );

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
