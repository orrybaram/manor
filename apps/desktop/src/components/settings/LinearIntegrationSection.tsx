import { useState } from "react";
import LinkIcon from "lucide-react/dist/esm/icons/link";
import Unlink from "lucide-react/dist/esm/icons/unlink";
import { useProjectStore } from "../../store/project-store";
import { toast } from "../../toast";
import { isLinuxDesktop } from "../../lib/platform";
import { useMountEffect } from "../../hooks/useMountEffect";
import { autoMatchLinearTeams } from "../../lib/linear-auto-match";
import { Button } from "../ui/Button/Button";
import { Link } from "../ui/Link/Link";
import { Input } from "../ui/Input";
import { Stack, Row } from "../ui/Layout/Layout";
import { SectionTitle } from "./SectionTitle";
import styles from "./SettingsModal/SettingsModal.module.css";

export function LinearIntegrationSection() {
  const [connected, setConnected] = useState(false);
  const [viewer, setViewer] = useState<{ name: string; email: string } | null>(
    null,
  );
  const [apiKey, setApiKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const loadProjects = useProjectStore((s) => s.loadProjects);

  useMountEffect(() => {
    const refresh = () =>
      window.electronAPI.linear.isConnected().then(async (isConnected) => {
        setConnected(isConnected);
        if (isConnected) {
          try {
            const v = await window.electronAPI.linear.getViewer();
            setViewer(v);
          } catch {
            // token may be stale
          }
        } else {
          setViewer(null);
        }
      });
    void refresh();
    // The key was saved or cleared elsewhere.
    return window.electronAPI.linear.onConnectionChanged(() => void refresh());
  });

  const handleConnect = async () => {
    if (!apiKey.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const v = await window.electronAPI.linear.connect(apiKey.trim());
      setViewer(v);
      setConnected(true);
      setApiKey("");
      // Auto-match projects, each written to its own server.
      const count = await autoMatchLinearTeams(useProjectStore.getState().projects);
      setMatchCount(count);
      loadProjects();
      toast.success("Linear connected", {
        id: "linear-connected",
        detail:
          count > 0 ? `Auto-matched ${count} project${count !== 1 ? "s" : ""}` : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect");
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnect = async () => {
    await window.electronAPI.linear.disconnect();
    setConnected(false);
    setViewer(null);
    setMatchCount(null);
  };

  return (
    <Stack gap="xs">
      <SectionTitle id="integrations-linear">Linear</SectionTitle>
      <div className={styles.sectionDescription}>
        Connect Linear to sync tasks, track project progress, and auto-match
        teams to your projects.
      </div>
      {connected ? (
        <Stack gap="sm">
          <div className={styles.linearStatus}>
            <LinkIcon size={14} />
            <span>Connected as {viewer?.name ?? "..."}</span>
          </div>
          {matchCount !== null && matchCount > 0 && (
            <div className={styles.linearMatchInfo}>
              Auto-matched {matchCount} project{matchCount !== 1 ? "s" : ""} to
              Linear teams
            </div>
          )}
          <Button
            variant="secondary"
            className={styles.linearButton}
            onClick={handleDisconnect}
          >
            <Unlink size={13} />
            Disconnect
          </Button>
        </Stack>
      ) : (
        <Stack gap="xxs">
          <Row gap="sm">
            <Input
              type="password"
              placeholder="Paste your Linear API key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleConnect();
              }}
            />
            <Button
              variant="secondary"
              className={styles.linearButton}
              onClick={handleConnect}
              disabled={loading || !apiKey.trim()}
            >
              {loading ? "Connecting..." : "Connect"}
            </Button>
          </Row>
          {error && <div className={styles.linearError}>{error}</div>}
          <div className={styles.fieldHint}>
            Get your API key from{" "}
            <Link href="https://linear.app/trytango/settings/account/security">
              Linear Settings
            </Link>
            .{" "}
            {isLinuxDesktop()
              ? "Your key is stored encrypted, using your system keyring."
              : "Your key is stored securely in the macOS Keychain — you may be prompted for your login password."}
          </div>
        </Stack>
      )}
    </Stack>
  );
}
