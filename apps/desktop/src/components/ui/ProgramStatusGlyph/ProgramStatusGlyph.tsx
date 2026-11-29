import CircleCheck from "lucide-react/dist/esm/icons/circle-check";
import CircleHelp from "lucide-react/dist/esm/icons/circle-help";
import CircleX from "lucide-react/dist/esm/icons/circle-x";
import KeyRound from "lucide-react/dist/esm/icons/key-round";
import ShieldAlert from "lucide-react/dist/esm/icons/shield-alert";
import { programAttention, programStatusLine, type ProgramStatusRecord } from "../../../lib/program-status";
import { SpinnerLoader } from "../SpinnerLoader/SpinnerLoader";
import { Tooltip } from "../Tooltip/Tooltip";
import styles from "./ProgramStatusGlyph.module.css";

type ProgramStatusGlyphProps = {
  record: ProgramStatusRecord;
  size: "tab";
};

const GLYPH = {
  permission: { Icon: ShieldAlert, tone: "red", label: "Needs approval" },
  question: { Icon: CircleHelp, tone: "red", label: "Needs an answer" },
  auth: { Icon: KeyRound, tone: "yellow", label: "Needs login" },
  error: { Icon: CircleX, tone: "red", label: "Failed" },
  done: { Icon: CircleCheck, tone: "green", label: "Finished" },
} as const;

/**
 * A plain pane's Program status, in the slot an Agent dot takes: a spinner
 * while working, otherwise a glyph for what it needs (blocked on approval, an
 * answer or a login), a failure, or an unseen finish. Idle shows nothing. The
 * tooltip is `<app> · <msg>` and the progress.
 */
export function ProgramStatusGlyph(props: ProgramStatusGlyphProps) {
  const { record, size } = props;
  const line = programStatusLine(record);
  const attention = programAttention(record);

  if (record.state === "working") {
    return (
      <Tooltip label={line || "Working"}>
        <span
          className={styles.slot}
          data-testid="program-status"
          data-state="working"
          aria-label={line ? `Working: ${line}` : "Working"}
          role="img"
        >
          <SpinnerLoader size={size} variant="working" />
        </span>
      </Tooltip>
    );
  }
  if (!attention) return null;

  const { Icon, tone, label } = GLYPH[attention];
  return (
    <Tooltip label={line ? `${label}: ${line}` : label}>
      <span
        className={`${styles.slot} ${styles[tone]}`}
        data-testid="program-status"
        data-state={record.state}
        data-kind={record.state === "blocked" ? attention : undefined}
        aria-label={line ? `${label}: ${line}` : label}
        role="img"
      >
        <Icon size={12} aria-hidden />
      </span>
    </Tooltip>
  );
}
