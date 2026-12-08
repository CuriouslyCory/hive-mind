import type { TrackerScanKind } from "@hivemind/db/schema";

export const TRACKER_REPO = "CuriouslyCory/hive-mind";

export const TRACKER_SCAN_SKILLS = {
  git_history: "tracker-git-scan",
  backlog: "tracker-backlog-review",
} as const satisfies Record<TrackerScanKind, string>;

export function issueUrl(issueNumber: number): string {
  return `https://github.com/${TRACKER_REPO}/issues/${issueNumber}`;
}

export function pullUrl(prNumber: number): string {
  return `https://github.com/${TRACKER_REPO}/pull/${prNumber}`;
}
