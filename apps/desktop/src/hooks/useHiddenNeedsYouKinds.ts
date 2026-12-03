import { useMemo } from "react";
import { usePreferencesStore } from "../store/preferences-store";
import { parseHiddenKinds, type NeedsYouKind } from "../lib/needs-you-filter";

/** The kinds the user's Needs you filter leaves out. */
export function useHiddenNeedsYouKinds(): Set<NeedsYouKind> {
  const saved = usePreferencesStore((s) => s.preferences.needsYouHiddenKinds);
  return useMemo(() => parseHiddenKinds(saved), [saved]);
}
