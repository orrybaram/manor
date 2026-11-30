import FolderPlus from "lucide-react/dist/esm/icons/folder-plus";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import type { ProbeResult, RepoCandidate } from "../../../electron/first-run/setup-facts";
import { Button } from "../ui/Button/Button";
import shared from "../EmptyState.module.css";
import { lastCommitLabel, tildePath } from "./welcome-steps";
import { CouldNotCheck, StateRow } from "./welcome-parts";
import styles from "./Welcome.module.css";

type ProjectStepProps = {
  repos: ProbeResult<{ candidates: RepoCandidate[] }> | null;
  /** The project added this run, if any. */
  added: { name: string; path: string } | null;
  /**
   * A rerun's project, already in Manor: the first card, picked to keep it.
   * Its path is its `selected` value.
   */
  current?: { name: string; path: string } | null;
  /** The repo card picked; "Add project" adds it. */
  selected: string | null;
  onSelect: (path: string) => void;
  onAddLocal: () => void;
  onClone: () => void;
  /** Now, for "last commit 2h ago". */
  now: number;
};

/** Step 4: a recent repo, a folder, or a clone. */
export function ProjectStep(props: ProjectStepProps) {
  const { repos, added, current = null, selected, onSelect, onAddLocal, onClone, now } = props;

  if (added) {
    return (
      <StateRow
        tone="done"
        title={`Added ${added.name}`}
        detail={<span className={styles.mono}>{tildePath(added.path)}</span>}
        data-testid="welcome-project-added"
      />
    );
  }

  const candidates = repos?.status === "ok" ? repos.candidates : [];

  return (
    <>
      {!repos && <StateRow tone="loading" title="Looking for git repos in your home folder…" />}
      {repos?.status === "unknown" && <CouldNotCheck what="for git repos" probe={repos} />}
      {repos?.status === "ok" && candidates.length === 0 && !current && (
        <span className={styles.muted}>
          No git repos in ~/Code, ~/src or the other usual folders. Open a folder or clone one.
        </span>
      )}
      <div className={styles.cards} role="radiogroup" aria-label="Repos">
        {current && (
          <button
            type="button"
            role="radio"
            aria-checked={selected === current.path}
            className={`${styles.card} ${selected === current.path ? styles.cardSelected : ""}`}
            onClick={() => onSelect(current.path)}
            data-testid="welcome-current-project"
          >
            <span className={styles.cardTitle}>
              {current.name}
              <span className={styles.radio} />
            </span>
            <span className={`${styles.mono} ${styles.muted}`} title={current.path}>
              {tildePath(current.path)}
            </span>
            <span className={styles.muted}>Current project</span>
          </button>
        )}
        {candidates.map((repo) => {
          const isSelected = repo.path === selected;
          return (
            <button
              key={repo.path}
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`${styles.card} ${isSelected ? styles.cardSelected : ""}`}
              onClick={() => onSelect(repo.path)}
              data-testid="welcome-repo"
            >
              <span className={styles.cardTitle}>
                {repo.name}
                <span className={styles.radio} />
              </span>
              <span className={`${styles.mono} ${styles.muted}`} title={repo.path}>
                {tildePath(repo.path)}
              </span>
              <span className={styles.muted}>{lastCommitLabel(repo.lastCommitAt, now)}</span>
            </button>
          );
        })}
        <div className={`${styles.card} ${styles.dashed}`} data-testid="add-project-card">
          <Button
            variant="ghost"
            className={shared.action}
            onClick={onAddLocal}
            data-testid="import-project-button"
          >
            <span className={shared.actionIcon}>
              <FolderPlus size={16} />
            </span>
            <span className={shared.actionLabel}>Open a folder</span>
          </Button>
          <Button
            variant="ghost"
            className={shared.action}
            onClick={onClone}
            data-testid="add-remote-project-button"
          >
            <span className={shared.actionIcon}>
              <FolderGit2 size={16} />
            </span>
            <span className={shared.actionLabel}>Clone from a repo</span>
          </Button>
        </div>
      </div>
    </>
  );
}
