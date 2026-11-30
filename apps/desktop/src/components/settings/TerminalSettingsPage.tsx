import { useState, type FormEvent } from "react";
import { usePreferencesStore } from "../../store/preferences-store";
import { setTrustedPrograms } from "../../store/resume-offer-store";
import {
  normalizeProgramName,
  withTrusted,
  withoutTrusted,
} from "../../lib/program-resume";
import { Input } from "../ui/Input";
import { Button } from "../ui/Button/Button";
import { Row, Stack } from "../ui/Layout/Layout";
import { SectionTitle } from "./SectionTitle";
import modalStyles from "./SettingsModal/SettingsModal.module.css";
import styles from "./TerminalSettingsPage.module.css";

const ADDED_FROM = {
  prompt: "added from a resume prompt",
  settings: "added in Settings",
} as const;

/**
 * Settings › Terminal. "Programs that resume on their own": a restored pane
 * whose program left a Resume record runs it again without asking when the
 * program is listed here; anything else asks first, in the pane's strip.
 */
export function TerminalSettingsPage() {
  const trusted = usePreferencesStore((s) => s.preferences.resumeTrustedPrograms) ?? [];
  const [draft, setDraft] = useState("");
  const name = normalizeProgramName(draft);
  const duplicate = name !== null && trusted.some((p) => p.name === name);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (name === null || duplicate) return;
    setTrustedPrograms(withTrusted(trusted, name, "settings"));
    setDraft("");
  };

  return (
    <Stack className={modalStyles.pageContent}>
      <Stack gap="xs">
        <SectionTitle id="terminal-resume">Programs that resume on their own</SectionTitle>
        <p className={styles.hint}>
          After Manor restarts, these come back without asking. Anything else asks first.
        </p>
        <div data-testid="resume-trusted-list">
          {trusted.length > 0 ? (
            <ul className={styles.list}>
              {trusted.map((program) => (
                <li key={program.name} className={styles.item} data-testid="resume-trusted-item">
                  <span className={styles.name}>{program.name}</span>
                  <span className={styles.from}>{ADDED_FROM[program.addedFrom]}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Remove ${program.name}`}
                    onClick={() => setTrustedPrograms(withoutTrusted(trusted, program.name))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>
              None yet. Choose Always on a resume prompt, or add one here.
            </p>
          )}
        </div>
        <form onSubmit={add}>
          <Row gap="sm">
            <Input
              type="text"
              monospace
              className={styles.input}
              placeholder="program name, e.g. htop"
              aria-label="Program name"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              data-testid="resume-trusted-input"
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={name === null || duplicate}
              data-testid="resume-trusted-add"
            >
              Add
            </Button>
          </Row>
        </form>
      </Stack>
    </Stack>
  );
}
