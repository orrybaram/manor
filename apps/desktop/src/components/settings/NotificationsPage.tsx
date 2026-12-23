import { Switch } from "../ui/Switch/Switch";
import { Select } from "../ui/Input";
import { Stack } from "../ui/Layout/Layout";
import { SectionTitle } from "./SectionTitle";
import styles from "./SettingsModal/SettingsModal.module.css";
import { usePreferencesStore } from "../../store/preferences-store";
import { InboxCards } from "./InboxCards";
import { isLinuxDesktop } from "../../lib/platform";

const isMac =
  navigator.platform.includes("Mac") || navigator.userAgent.includes("Mac");

const MAC_SOUNDS = [
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Glass",
  "Hero",
  "Morse",
  "Ping",
  "Pop",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink",
];

export function NotificationsPage() {
  const { preferences, set } = usePreferencesStore();
  const isLinux = isLinuxDesktop();

  return (
    <Stack className={styles.pageContent}>
      <div className={styles.notifToggleCard}>
        <div>
          <div className={styles.notifToggleTitle}>
            Enable Desktop Notifications
          </div>
          <div className={styles.notifToggleDesc}>
            Receive native desktop notifications for agent activity. You can
            customize which events trigger notifications below.
          </div>
        </div>
        <Switch
          checked={
            preferences.notifyOnResponse || preferences.notifyOnRequiresInput
          }
          onCheckedChange={(checked) => {
            set("notifyOnResponse", checked);
            set("notifyOnRequiresInput", checked);
          }}
        />
      </div>

      <Stack gap="xs">
        <SectionTitle id="notifications-triggers">Notify me when...</SectionTitle>

        <label className={styles.notifRow}>
          <span>Agent responds</span>
          <Switch
            checked={preferences.notifyOnResponse}
            onCheckedChange={(checked) => set("notifyOnResponse", checked)}
          />
        </label>

        <label className={styles.notifRow}>
          <span>Agent needs input</span>
          <Switch
            checked={preferences.notifyOnRequiresInput}
            onCheckedChange={(checked) => set("notifyOnRequiresInput", checked)}
          />
        </label>

        <div className={styles.notifRow}>
          <span>Notification sound</span>
          <Select
            value={
              preferences.notificationSound === false
                ? "none"
                : preferences.notificationSound
            }
            onChange={(e) => {
              const val = e.target.value;
              if (val !== "none") {
                window.electronAPI.preferences.playSound(val);
              }
              set("notificationSound", val === "none" ? false : val);
            }}
          >
            <option value="none">None</option>
            {isLinux ? (
              // The desktop picks the sound. The name kept is the one a Mac
              // would play, so any stored one reads as on.
              <option value={preferences.notificationSound || "Glass"}>
                System default
              </option>
            ) : (
              MAC_SOUNDS.map((sound) => (
                <option key={sound} value={sound}>
                  {sound}
                </option>
              ))
            )}
          </Select>
        </div>

        {(isMac || isLinux) && (
          <label className={styles.notifRow}>
            <span>
              {isLinux
                ? "Show dock badge when agents need input"
                : "Show dock badge for agent responses"}
            </span>
            <Switch
              checked={preferences.dockBadgeEnabled}
              onCheckedChange={(checked) => set("dockBadgeEnabled", checked)}
            />
          </label>
        )}
      </Stack>

      <Stack gap="xs">
        <SectionTitle id="notifications-pr">Pull requests</SectionTitle>

        <label className={styles.notifRow}>
          <span>New comment</span>
          <Switch
            checked={preferences.notifyOnPrComment}
            onCheckedChange={(checked) => set("notifyOnPrComment", checked)}
          />
        </label>

        <label
          className={`${styles.notifRow} ${styles.notifSubRow}`}
          data-disabled={!preferences.notifyOnPrComment}
        >
          <span>Include bots (GitHub Actions, Dependabot)</span>
          <Switch
            checked={preferences.notifyOnBotPrComments}
            disabled={!preferences.notifyOnPrComment}
            onCheckedChange={(checked) => set("notifyOnBotPrComments", checked)}
          />
        </label>

        <label
          className={`${styles.notifRow} ${styles.notifSubRow}`}
          data-disabled={!preferences.notifyOnPrComment}
        >
          <span>Include my own comments</span>
          <Switch
            checked={preferences.notifyOnOwnPrComments}
            disabled={!preferences.notifyOnPrComment}
            onCheckedChange={(checked) => set("notifyOnOwnPrComments", checked)}
          />
        </label>

        <label className={styles.notifRow}>
          <span>Review approved</span>
          <Switch
            checked={preferences.notifyOnPrApproved}
            onCheckedChange={(checked) => set("notifyOnPrApproved", checked)}
          />
        </label>

        <label className={styles.notifRow}>
          <span>Changes requested</span>
          <Switch
            checked={preferences.notifyOnPrChangesRequested}
            onCheckedChange={(checked) =>
              set("notifyOnPrChangesRequested", checked)
            }
          />
        </label>

        <label className={styles.notifRow}>
          <span>CI checks failed</span>
          <Switch
            checked={preferences.notifyOnPrChecksFailed}
            onCheckedChange={(checked) =>
              set("notifyOnPrChecksFailed", checked)
            }
          />
        </label>
      </Stack>

      <InboxCards />
    </Stack>
  );
}
