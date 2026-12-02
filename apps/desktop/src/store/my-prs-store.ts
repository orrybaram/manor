import { create } from "zustand";
import type { MyOpenPr } from "../lib/pr-info";

interface MyPrsState {
  /** Each project's open PRs that the signed-in GitHub user opened, by project id. */
  byProject: Readonly<Record<string, readonly MyOpenPr[]>>;
  setPrs: (projectId: string, prs: readonly MyOpenPr[]) => void;
}

/** The user's own open PRs, as the PR poll last saw them. */
export const useMyPrsStore = create<MyPrsState>((set) => ({
  byProject: {},
  setPrs: (projectId, prs) =>
    set((s) =>
      // An unchanged poll must not re-render the dashboard.
      JSON.stringify(s.byProject[projectId]) === JSON.stringify(prs)
        ? s
        : { byProject: { ...s.byProject, [projectId]: prs } },
    ),
}));
