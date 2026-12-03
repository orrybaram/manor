import * as Popover from "@radix-ui/react-popover";
import ListFilter from "lucide-react/dist/esm/icons/list-filter";
import {
  NEEDS_YOU_KIND_GROUPS,
  type NeedsYouKind,
} from "../../../lib/needs-you-filter";
import { onMenuListKeyDown } from "../../tasks/task-menus";
import styles from "../../tasks/TaskFilterMenu.module.css";
import { Button } from "../../ui/Button/Button";
import { Checkbox } from "../../ui/Checkbox/Checkbox";
import { CountBadge } from "../../ui/CountBadge/CountBadge";
import { FILTER_KIND_LABEL } from "./needs-you-labels";

type NeedsYouFilterMenuProps = {
  hidden: ReadonlySet<NeedsYouKind>;
  /** Items per kind; absent is none. */
  counts: Partial<Record<NeedsYouKind, number>>;
  onChange: (hidden: NeedsYouKind[]) => void;
};

/**
 * Needs you's Filter button, as the Tasks view's: a popover of the kinds,
 * ticked when shown. Its badge is how many kinds are hidden.
 */
export function NeedsYouFilterMenu(props: NeedsYouFilterMenuProps) {
  const { hidden, counts, onChange } = props;

  const toggle = (kind: NeedsYouKind, shown: boolean) => {
    const others = [...hidden].filter((k) => k !== kind);
    onChange(shown ? others : [...others, kind]);
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          variant="secondary"
          className={`${styles.trigger} ${hidden.size > 0 ? styles.triggerActive : ""}`}
          aria-label={
            hidden.size > 0
              ? `Filter Needs you, ${hidden.size} ${hidden.size === 1 ? "kind" : "kinds"} hidden`
              : "Filter Needs you"
          }
        >
          <ListFilter size={14} />
          Filter
          {hidden.size > 0 && <CountBadge count={hidden.size} size="sm" tone="accent" />}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={styles.popover}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
        >
          <div className={styles.list} onKeyDown={onMenuListKeyDown}>
            {NEEDS_YOU_KIND_GROUPS.map((group) => (
              <div key={group.label} className={styles.list} role="group" aria-label={group.label}>
                <div className={styles.heading}>{group.label}</div>
                {group.kinds.map((kind) => (
                  <label key={kind} className={styles.option}>
                    <Checkbox
                      checked={!hidden.has(kind)}
                      onCheckedChange={(next) => toggle(kind, next === true)}
                      data-menu-item
                    />
                    <span className={styles.optionLabel}>{FILTER_KIND_LABEL[kind]}</span>
                    <span className={styles.optionCount}>{counts[kind] ?? 0}</span>
                  </label>
                ))}
              </div>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
