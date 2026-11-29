import type { StatsSummary } from "../../../electron.d";
import {
  progressRatio,
  trackState,
  trackTitles,
  type BadgeSectionMeta,
} from "../../../lib/badges";
import { BadgeRow, ProgressBar } from "./BadgeRow";
import { isHiddenSecret, isHiddenTrack, trackEntries } from "./trophy-data";
import styles from "./TrophyRoom.module.css";

type TrackPaneProps = {
  section: BadgeSectionMeta;
  summary: StatsSummary;
  revealed: ReadonlySet<string>;
  onReveal: (id: string) => void;
};

/**
 * One track: the track card (how close you are, and the titles it awards on
 * the way), then its badges.
 */
export function TrackPane(props: TrackPaneProps) {
  const { section, summary, revealed, onReveal } = props;

  const state = trackState(section, summary);
  const entries = trackEntries(section, summary);
  const hidden = isHiddenTrack(section, summary, revealed);
  const name = hidden ? "???" : section.name;

  return (
    <section className={styles.pane} aria-label={name}>
      <div className={styles.trackCard}>
        <div className={styles.trackTop}>
          <div className={styles.trackCopy}>
            <span className={styles.trackName}>{name}</span>
            <span className={styles.trackBlurb}>
              {hidden ? "A hidden track." : section.blurb}
            </span>
          </div>
          <span className={styles.trackCount}>
            {state.earned}
            <span
              className={styles.trackCountTotal}
            >{` / ${state.total}`}</span>
          </span>
        </div>
        <ProgressBar
          ratio={progressRatio({
            current: state.earned,
            target: state.total,
          })}
          label={`${name} progress`}
          tone="track"
        />
        <ol className={styles.trackLadder} aria-label="Titles">
          {trackTitles(section).map((t) => {
            const held = state.earned >= t.need;
            return (
              <li
                key={t.step}
                className={styles.trackRung}
                data-held={held || undefined}
              >
                <span className={styles.trackTitle}>
                  {hidden ? "???" : t.title}
                </span>
                <span className={styles.trackNeed}>
                  {held ? "earned" : `at ${t.need} badges`}
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      <div className={styles.rows}>
        {entries.map((entry) => (
          <BadgeRow
            key={entry.badge.id}
            entry={entry}
            hidden={isHiddenSecret(entry, revealed)}
            onReveal={onReveal}
          />
        ))}
      </div>
    </section>
  );
}
