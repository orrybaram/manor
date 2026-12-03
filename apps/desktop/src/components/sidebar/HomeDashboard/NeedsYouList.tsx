import type { NeedsYouCard } from "../../../lib/home-dashboard-studio";
import type { NewWorkspaceHandler } from "../../../lib/start-issue-work";
import { useSnoozeStore } from "../../../store/snooze-store";
import { AnimatedCount } from "../../ui/AnimatedCount/AnimatedCount";
import { NeedsYouRow } from "./NeedsYouRow";
import { useDashboardAnimate } from "./useDashboardAnimate";
import { useSelectWorkspace } from "./useSelectWorkspace";
import styles from "./NeedsYouList.module.css";

type NeedsYouListProps = {
  /** Visible items, snoozed ones already dropped, in `needsYouItems` tier order. */
  cards: readonly NeedsYouCard[];
  /** Opens the New Workspace dialog, for a PR no workspace has. */
  onNewWorkspace?: NewWorkspaceHandler;
};

/**
 * The Needs you section: one aligned row per item, each saying why it
 * needs the user, with one primary action and a snooze.
 */
export function NeedsYouList(props: NeedsYouListProps) {
  const { cards, onNewWorkspace } = props;

  const snooze = useSnoozeStore((s) => s.snooze);
  const selectWorkspace = useSelectWorkspace();
  const animateBody = useDashboardAnimate();
  const animateRows = useDashboardAnimate<HTMLUListElement>();

  return (
    <section className={styles.section} aria-label="Needs you">
      <h2 className={styles.heading}>
        Needs you
        {cards.length > 0 && <AnimatedCount value={cards.length} className={styles.count} />}
      </h2>
      <div ref={animateBody}>
        {cards.length === 0 ? (
          <p className={styles.empty}>Nothing needs you right now.</p>
        ) : (
          <ul ref={animateRows} className={styles.rows}>
            {cards.map((card) => (
              <NeedsYouRow
                key={card.key}
                card={card}
                onNewWorkspace={onNewWorkspace}
                onOpenWorkspace={selectWorkspace}
                onSnooze={(key) => snooze(key)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
