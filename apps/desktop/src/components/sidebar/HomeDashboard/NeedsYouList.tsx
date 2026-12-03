import type { NeedsYouCard, NeedsYouFilterCounts } from "../../../lib/home-dashboard-studio";
import type { NeedsYouKind } from "../../../lib/needs-you-filter";
import type { NewWorkspaceHandler } from "../../../lib/start-issue-work";
import { usePreferencesStore } from "../../../store/preferences-store";
import { useSnoozeStore } from "../../../store/snooze-store";
import { AnimatedCount } from "../../ui/AnimatedCount/AnimatedCount";
import { Button } from "../../ui/Button/Button";
import { NeedsYouFilterMenu } from "./NeedsYouFilterMenu";
import { NeedsYouRow } from "./NeedsYouRow";
import { useDashboardAnimate } from "./useDashboardAnimate";
import { useSelectWorkspace } from "./useSelectWorkspace";
import styles from "./NeedsYouList.module.css";

type NeedsYouListProps = {
  /** Visible items, filtered-out and snoozed ones already dropped, in `needsYouItems` tier order. */
  cards: readonly NeedsYouCard[];
  /** The kinds the filter leaves out. */
  hiddenKinds: ReadonlySet<NeedsYouKind>;
  filterCounts: NeedsYouFilterCounts;
  /** Opens the New Workspace dialog, for a PR no workspace has. */
  onNewWorkspace?: NewWorkspaceHandler;
};

/**
 * The Needs you section: one aligned row per item, each saying why it
 * needs the user, with one primary action and a snooze.
 */
export function NeedsYouList(props: NeedsYouListProps) {
  const { cards, hiddenKinds, filterCounts, onNewWorkspace } = props;

  const snooze = useSnoozeStore((s) => s.snooze);
  const setPreference = usePreferencesStore((s) => s.set);
  const setHidden = (kinds: NeedsYouKind[]) => setPreference("needsYouHiddenKinds", kinds);
  const selectWorkspace = useSelectWorkspace();
  const animateBody = useDashboardAnimate();
  const animateRows = useDashboardAnimate<HTMLUListElement>();

  return (
    <section className={styles.section} aria-label="Needs you">
      <div className={styles.header}>
        <h2 className={styles.heading}>
          Needs you
          {cards.length > 0 && <AnimatedCount value={cards.length} className={styles.count} />}
        </h2>
        <NeedsYouFilterMenu hidden={hiddenKinds} counts={filterCounts.byKind} onChange={setHidden} />
      </div>
      <div ref={animateBody}>
        {cards.length === 0 ? (
          <p className={styles.empty}>{filterCounts.hidden > 0 ? "Nothing else needs you right now." : "Nothing needs you right now."}</p>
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
        {filterCounts.hidden > 0 && (
          <p className={styles.hidden}>
            {filterCounts.hidden} hidden by your filter.
            <Button variant="link" size="sm" className={styles.showAll} onClick={() => setHidden([])}>
              Show all
            </Button>
          </p>
        )}
      </div>
    </section>
  );
}
