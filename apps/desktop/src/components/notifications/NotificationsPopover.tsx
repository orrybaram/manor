import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import * as Popover from "@radix-ui/react-popover";
import AtSign from "lucide-react/dist/esm/icons/at-sign";
import Award from "lucide-react/dist/esm/icons/award";
import Bell from "lucide-react/dist/esm/icons/bell";
import Bot from "lucide-react/dist/esm/icons/bot";
import CalendarClock from "lucide-react/dist/esm/icons/calendar-clock";
import CalendarX from "lucide-react/dist/esm/icons/calendar-x";
import CheckCheck from "lucide-react/dist/esm/icons/check-check";
import CircleHelp from "lucide-react/dist/esm/icons/circle-help";
import CircleCheck from "lucide-react/dist/esm/icons/circle-check";
import CircleDot from "lucide-react/dist/esm/icons/circle-dot";
import CircleX from "lucide-react/dist/esm/icons/circle-x";
import GitPullRequest from "lucide-react/dist/esm/icons/git-pull-request";
import Inbox from "lucide-react/dist/esm/icons/inbox";
import MessageSquare from "lucide-react/dist/esm/icons/message-square";
import ShieldAlert from "lucide-react/dist/esm/icons/shield-alert";
import Smile from "lucide-react/dist/esm/icons/smile";
import Trash2 from "lucide-react/dist/esm/icons/trash-2";
import UserRound from "lucide-react/dist/esm/icons/user-round";
import type { NotificationKind, NotificationRecord } from "../../electron.d";
import type { PrComment } from "../../lib/pr-info";
import { useNotificationStore } from "../../store/notification-store";
import { useHostStore } from "../../store/host-store";
import { navigateToNotification } from "../../utils/notification-navigation";
import { onUiRequest } from "../../utils/ui-request";
import {
  BUCKET_ORDER,
  getDateBucket,
  type DateBucket,
} from "../../utils/date-buckets";
import { relativeShortThenDate } from "../../utils/relative-time";
import { hostLabel, isRemoteHost } from "../../lib/hosts";
import { Button } from "../ui/Button/Button";
import { PrCommentCard } from "../ui/PrCommentCard/PrCommentCard";
import { ToggleGroup } from "../ui/ToggleGroup/ToggleGroup";
import { Tooltip } from "../ui/Tooltip/Tooltip";
import styles from "./NotificationsPopover.module.css";

const ICON_FOR: Record<NotificationKind, typeof Bell> = {
  "agent-responded": Bot,
  "agent-requires-input": CircleHelp,
  "pr-comment": MessageSquare,
  "pr-approved": CircleCheck,
  "pr-changes-requested": CircleX,
  "pr-checks-failed": CircleX,
  "badge-unlocked": Award,
  "automation-ran": CalendarClock,
  "automation-failed": CalendarX,
  "program-blocked": ShieldAlert,
  "program-error": CircleX,
  "program-done": CircleCheck,
  "github-review-requested": GitPullRequest,
  "github-mentioned": AtSign,
  "github-team-mentioned": AtSign,
  "github-assigned": UserRound,
  "github-security-alert": ShieldAlert,
  "linear-assigned": UserRound,
  "linear-mentioned": AtSign,
  "linear-comment": MessageSquare,
  "linear-status-changed": CircleDot,
  "linear-triage": Inbox,
  "linear-review": GitPullRequest,
  "linear-reaction": Smile,
};

const TONE_FOR: Partial<Record<NotificationKind, string>> = {
  "agent-requires-input": styles.iconAttention,
  "pr-approved": styles.iconSuccess,
  "pr-changes-requested": styles.iconError,
  "pr-checks-failed": styles.iconError,
  "automation-failed": styles.iconError,
  "program-blocked": styles.iconAttention,
  "program-error": styles.iconError,
  "program-done": styles.iconSuccess,
};

/**
 * The two families a record can belong to, which is the axis worth filtering
 * on: an agent did something, a pull request did something, or an issue did,
 * since a chip per kind would not fit a 300px popover.
 */
type KindFilter = "all" | "agent" | "pr" | "issue";

const FILTER_OPTIONS: { value: KindFilter; label: ReactNode }[] = [
  { value: "all", label: "All" },
  {
    value: "agent",
    label: (
      <>
        <Bot size={11} /> Agents
      </>
    ),
  },
  {
    value: "pr",
    label: (
      <>
        <GitPullRequest size={11} /> PRs
      </>
    ),
  },
  {
    value: "issue",
    label: (
      <>
        <CircleDot size={11} /> Issues
      </>
    ),
  },
];

/** Linear items, and GitHub items whose page is an issue rather than a PR. */
function isIssueRecord({ kind, target }: NotificationRecord): boolean {
  if (kind.startsWith("linear-")) return true;
  return kind.startsWith("github-") && target?.type === "url" && /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\//.test(target.url);
}

function matchesFilter(record: NotificationRecord, filter: KindFilter): boolean {
  if (filter === "all") return true;
  const { kind } = record;
  // An automation's run is an agent starting, or failing to.
  const isAgent =
    kind.startsWith("agent-") || kind.startsWith("automation-") || kind.startsWith("program-");
  if (filter === "agent") return isAgent;
  const isIssue = isIssueRecord(record);
  return filter === "issue" ? isIssue : !isAgent && !isIssue;
}

/**
 * A comment notification recorded before empty comments were filtered at
 * delivery — a bodiless review has nothing to read, so hide it.
 */
function isEmptyComment(record: NotificationRecord): boolean {
  return record.kind === "pr-comment" && record.comment?.body.trim() === "";
}

/**
 * How long the pointer must rest on a row before the comment opens (#177).
 * Long enough that sweeping down the list to click a row never opens one.
 */
const COMMENT_HOVER_DELAY = 1000;
/** Grace period to cross the gap from the row into the preview. */
const COMMENT_CLOSE_DELAY = 150;
/**
 * How long the pointer must rest on an unread row before it counts as read.
 * Reading the title and body takes about this long; passing over the row on
 * the way somewhere else takes far less.
 */
const READ_HOVER_DELAY = 3000;

/**
 * Marks an unread notification read once the pointer has rested on its row
 * for `READ_HOVER_DELAY`. Returns the handlers to spread on the row; leaving
 * early cancels, and a row that is already read arms nothing. Keyboard focus
 * arms the same timer as a hover — arrowing onto a row and pausing there
 * reads it exactly as resting the pointer on it would.
 */
function useHoverMarksRead(record: NotificationRecord) {
  const markRead = useNotificationStore((s) => s.markRead);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const arm = useCallback(() => {
    cancel();
    if (record.read) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void markRead(record.id, record.hostId);
    }, READ_HOVER_DELAY);
  }, [cancel, markRead, record.id, record.hostId, record.read]);

  useEffect(() => cancel, [cancel]);

  return {
    onMouseEnter: arm,
    onMouseLeave: cancel,
    onFocus: arm,
    onBlur: cancel,
  };
}

/** One notification row; its own component so the hover-to-read timer has a home. */
function NotificationRow(props: {
  record: NotificationRecord;
  onClick: (record: NotificationRecord) => void;
}) {
  const { record, onClick } = props;
  const hover = useHoverMarksRead(record);
  const Icon = ICON_FOR[record.kind] ?? Bell;
  const tone = TONE_FOR[record.kind];
  // A run fires on the host that keeps it: a remote one says which.
  const hostName = useHostStore((s) => {
    if (!record.kind.startsWith("automation-") || !record.hostId) return null;
    const host = s.hosts.find((h) => h.hostId === record.hostId);
    return host && isRemoteHost(host.hostId) ? hostLabel(host.hostId, s.hosts) : null;
  });

  return (
    <div
      className={`${styles.row} ${record.read ? styles.rowRead : ""}`}
      data-testid="notification-row"
      data-kind={record.kind}
      data-read={record.read ? "true" : "false"}
      role="button"
      tabIndex={0}
      onClick={() => onClick(record)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick(record);
        }
      }}
      {...hover}
    >
      <Icon size={13} className={`${styles.rowIcon} ${tone ?? ""}`} />
      <div className={styles.rowText}>
        <div className={styles.rowTitle}>{record.title}</div>
        <div className={styles.rowBody}>
          {record.comment?.author && (
            <span
              className={styles.rowAuthor}
              data-testid="notification-author"
            >
              @{record.comment.author}
            </span>
          )}
          {record.body}
          {hostName && (
            <span className={styles.rowHost} data-testid="notification-host">
              {" "}
              · {hostName}
            </span>
          )}
        </div>
      </div>
      <span className={styles.rowTime}>
        {relativeShortThenDate(Date.parse(record.timestamp))}
      </span>
      {!record.read && <span className={styles.unreadDot} />}
    </div>
  );
}

/**
 * Wraps a `pr-comment` row so resting on it opens the comment beside the
 * list. Hover-intent, not click: a click is already "go there".
 *
 * `Popover.Anchor` rather than `Popover.Trigger` — the trigger would toggle
 * on click and fight the row's own handler.
 */
function CommentPreview(props: {
  comment: PrComment;
  children: ReactNode;
}) {
  const { comment, children } = props;
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleOpen = useCallback(() => {
    clearTimer();
    timerRef.current = setTimeout(() => setOpen(true), COMMENT_HOVER_DELAY);
  }, [clearTimer]);

  const scheduleClose = useCallback(() => {
    clearTimer();
    timerRef.current = setTimeout(() => setOpen(false), COMMENT_CLOSE_DELAY);
  }, [clearTimer]);

  // Entering the preview itself cancels the pending close from leaving the row.
  const holdOpen = useCallback(() => clearTimer(), [clearTimer]);

  // The list can close (Escape, outside click) with a timer still pending.
  useEffect(() => clearTimer, [clearTimer]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div
          className={styles.commentAnchor}
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
          onFocus={scheduleOpen}
          onBlur={scheduleClose}
          // Clicking the row navigates away and closes the whole list; a
          // preview left pending would open over nothing.
          onClick={clearTimer}
        >
          {children}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className={styles.commentPopover}
          data-testid="notification-comment"
          side="left"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onMouseEnter={holdOpen}
          onMouseLeave={scheduleClose}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <PrCommentCard comment={comment} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type NotificationsPanelProps = {
  /** Called after a row click has started navigating to its record — the
   *  container closes itself here. */
  onNavigate: () => void;
  /**
   * A touch screen: no hover-only comment previews (a tap is already "go
   * there", and nothing hovers), and thumb-sized header buttons.
   */
  touch?: boolean;
  /** Wraps the header's title, e.g. in a dialog's `Dialog.Title`. */
  wrapTitle?: (title: ReactElement) => ReactNode;
  /** After the header's own actions, e.g. a sheet's close button. */
  headerEnd?: ReactNode;
  /** The filter, when the container wants it to outlive the panel. */
  filter?: KindFilter;
  onFilterChange?: (filter: KindFilter) => void;
};

/**
 * The notification list itself: a header with mark-all-read and
 * clear, the kind filter, and the records grouped by day. Fills whatever
 * column it is put in; only the list scrolls. Shared by the desk's popover and
 * the phone's sheet.
 */
export function NotificationsPanel(props: NotificationsPanelProps) {
  const {
    onNavigate,
    touch = false,
    wrapTitle,
    headerEnd,
    filter: controlledFilter,
    onFilterChange,
  } = props;

  const [ownFilter, setOwnFilter] = useState<KindFilter>("all");
  const filter = controlledFilter ?? ownFilter;
  const setFilter = onFilterChange ?? setOwnFilter;
  const notifications = useNotificationStore((s) => s.notifications);
  const unreadCount = useNotificationStore((s) => s.unreadCount);
  const markAllRead = useNotificationStore((s) => s.markAllRead);
  const clear = useNotificationStore((s) => s.clear);
  const loadError = useNotificationStore((s) => s.loadError);
  const retry = useNotificationStore((s) => s.retry);

  const visible = notifications.filter(
    (n) => matchesFilter(n, filter) && !isEmptyComment(n),
  );

  const grouped = new Map<DateBucket, NotificationRecord[]>();
  for (const record of visible) {
    const bucket = getDateBucket(record.timestamp);
    const list = grouped.get(bucket);
    if (list) list.push(record);
    else grouped.set(bucket, [record]);
  }

  const handleRowClick = (record: NotificationRecord) => {
    onNavigate();
    void navigateToNotification(record);
  };

  /** ↑ / ↓ move focus between rows, the way the sidebar and tab bar do. */
  const handleListKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>(
        '[data-testid="notification-row"]',
      ),
    );
    if (rows.length === 0) return;
    e.preventDefault();
    const currentIndex = rows.indexOf(document.activeElement as HTMLElement);
    const nextIndex =
      e.key === "ArrowDown"
        ? Math.min(currentIndex + 1, rows.length - 1)
        : Math.max(currentIndex - 1, 0);
    rows[nextIndex]?.focus();
  }, []);

  const title = <span className={styles.headerTitle}>Notifications</span>;

  return (
    <div className={`${styles.panel} ${touch ? styles.panelTouch : ""}`}>
      <div className={styles.header}>
        {wrapTitle ? wrapTitle(title) : title}
        <Tooltip label="Mark all read">
          <Button
            variant="ghost"
            size="sm"
            className={styles.headerAction}
            aria-label="Mark all read"
            disabled={unreadCount === 0}
            onClick={() => void markAllRead()}
          >
            <CheckCheck size={touch ? 16 : 13} />
          </Button>
        </Tooltip>
        <Tooltip label="Clear">
          <Button
            variant="ghost"
            size="sm"
            className={styles.headerAction}
            aria-label="Clear"
            disabled={notifications.length === 0}
            onClick={() => void clear()}
          >
            <Trash2 size={touch ? 16 : 13} />
          </Button>
        </Tooltip>
        {headerEnd}
      </div>

      <div className={styles.filterBar} data-testid="notifications-filter">
        <ToggleGroup
          size="sm"
          value={filter}
          onChange={setFilter}
          options={FILTER_OPTIONS}
          aria-label="Filter notifications"
        />
      </div>

      <div className={styles.scrollArea} onKeyDown={handleListKeyDown}>
        {notifications.length === 0 && loadError !== null && (
          <div className={styles.empty} data-testid="notifications-load-failed">
            Couldn't load notifications. {loadError}{" "}
            <Button variant="link" onClick={() => void retry()}>
              Retry
            </Button>
          </div>
        )}
        {visible.length === 0 && !(notifications.length === 0 && loadError !== null) && (
          <div className={styles.empty} data-testid="notifications-empty">
            {notifications.length === 0
              ? "Nothing here yet."
              : "Nothing of this kind."}
          </div>
        )}

        {BUCKET_ORDER.map((bucket) => {
          const records = grouped.get(bucket);
          if (!records) return null;

          return (
            <div key={bucket} className={styles.dateGroup}>
              <div className={styles.dateGroupHeader}>{bucket}</div>
              {records.map((record) => {
                const row = (
                  <NotificationRow
                    key={record.id}
                    record={record}
                    onClick={handleRowClick}
                  />
                );
                if (!touch && record.kind === "pr-comment" && record.comment) {
                  return (
                    <CommentPreview key={record.id} comment={record.comment}>
                      {row}
                    </CommentPreview>
                  );
                }
                return row;
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The notification history. Click-triggered rather than
 * hover-triggered like `PrPopover`: this is something you deliberately open,
 * not a badge you brush past.
 */
type NotificationsPopoverProps = {
  /** Replaces the bell's default 24px lead styling, e.g. with a rail tile's. */
  triggerClassName?: string;
  /** Where the list opens: under the bell in the lead, beside it in the rail. */
  side?: "bottom" | "right";
};

export function NotificationsPopover(props: NotificationsPopoverProps) {
  const { triggerClassName, side = "bottom" } = props;
  const [open, setOpen] = useState(false);
  // Held here, not in the panel, so the choice survives closing the list.
  const [filter, setFilter] = useState<KindFilter>("all");
  const unreadCount = useNotificationStore((s) => s.unreadCount);

  useEffect(() => {
    return onUiRequest((request) => {
      if (request.type === "open-notifications") setOpen(true);
    });
  }, []);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Notifications" side={side}>
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={`${styles.bellButton} ${triggerClassName ?? ""}`}
            aria-label="Notifications"
            data-testid="notifications-bell"
          >
            <Bell size={14} />
            {unreadCount > 0 && (
              <span className={styles.badge} data-testid="notifications-badge" />
            )}
          </Button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          className={styles.popover}
          data-testid="notifications-popover"
          side={side}
          align={side === "bottom" ? "end" : "start"}
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          // A row click closes the list and navigates away; focus returning to
          // the bell would open its tooltip over whatever just opened.
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <NotificationsPanel
            onNavigate={() => setOpen(false)}
            filter={filter}
            onFilterChange={setFilter}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
