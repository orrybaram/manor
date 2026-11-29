import RotateCcw from "lucide-react/dist/esm/icons/rotate-ccw";
import X from "lucide-react/dist/esm/icons/x";
import { Button } from "../../ui/Button/Button";
import { displayArgv, programName } from "../../../lib/program-resume";
import {
  alwaysResume,
  dismissOffer,
  resumeOffer,
  useResumeOfferStore,
} from "../../../store/resume-offer-store";
import styles from "./ResumeStrip.module.css";

type ResumeStripProps = {
  paneId: string;
  /** Hands the keyboard back to the terminal once the strip is answered. */
  onAnswered?: () => void;
};

/**
 * The slim strip across a restored pane's top that offers to bring back
 * the program it ran (its Resume record): Resume, Always (trust the
 * program from now on) and ✕. The terminal stays usable underneath, and
 * typing into it leaves the strip up. Nothing for a pane with no offer.
 */
export function ResumeStrip(props: ResumeStripProps) {
  const { paneId, onAnswered } = props;
  const shown = useResumeOfferStore((s) => s.offers[paneId]);
  if (!shown) return null;
  const { offer, busy } = shown;
  // Escaped: a command may hold characters that hide or reorder text.
  const command = displayArgv(offer.argv);
  const full = offer.cwd ? `${command}\nin ${displayArgv([offer.cwd])}` : command;
  const program = programName(offer.argv[0] ?? "");
  return (
    <div className={styles.strip} data-testid="resume-strip" role="region" aria-label="Resume program">
      <RotateCcw size={13} className={styles.icon} aria-hidden />
      <span className={styles.label}>Resume</span>
      <span className={styles.command} title={full} data-testid="resume-strip-command">
        {command}
      </span>
      {busy && (
        <span className={styles.busy} data-testid="resume-strip-busy">
          Finish what's running here first
        </span>
      )}
      <Button
        variant="primary"
        size="sm"
        className={styles.button}
        onClick={() => {
          resumeOffer(paneId);
          onAnswered?.();
        }}
        data-testid="resume-strip-resume"
      >
        Resume
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className={styles.button}
        title={`Resume ${program} without asking from now on`}
        onClick={() => {
          alwaysResume(paneId, program);
          onAnswered?.();
        }}
        data-testid="resume-strip-always"
      >
        Always
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className={styles.dismiss}
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => {
          dismissOffer(paneId);
          onAnswered?.();
        }}
        data-testid="resume-strip-dismiss"
      >
        <X size={13} />
      </Button>
    </div>
  );
}
