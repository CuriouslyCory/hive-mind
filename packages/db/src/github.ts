import { canonicalJson } from "./fingerprint.ts";
import type {
  Backlog,
  BacklogEntry,
  GithubBinding,
  GithubFailure,
  GithubIssue,
  GithubPolicy,
  GithubSync,
} from "./schema/backlog.ts";

export type GithubChange =
  | ({ op: "githubConfigure"; enabled: boolean; policy?: GithubPolicy } & GithubBinding)
  | { op: "githubStart"; scanId: string; force: boolean }
  | { op: "githubFail"; scanId: string; error: GithubFailure }
  | ({
      op: "githubSync";
      scanId: string;
      issues: GithubIssue[];
      cursor: string | null;
    } & GithubBinding);

export function refreshStatus(sync: GithubSync, now: Date) {
  const running = !!sync.lease && Date.parse(sync.lease.expiresAt) > now.getTime();
  const error = sync.lease && !running ? ("interrupted" as const) : sync.error;
  const stale =
    !!error || !sync.lastSuccess || now.getTime() - Date.parse(sync.lastSuccess) >= 15 * 60_000;
  return { running, stale, error, partial: !!error };
}

export function githubWaiting(entry: BacklogEntry) {
  const info = entry.github;
  if (!info) return null;
  if (info.review) return `Review GitHub ${info.review}`;
  if (info.externalBlocker) return "Blocked outside this repository";
  if (info.blockedBy.length)
    return `Blocked by GitHub #${info.blockedBy.slice(0, 10).join(", #")}${info.blockedBy.length > 10 ? " …" : ""}`;
  return null;
}

function rank(entry: BacklogEntry, policy: GithubPolicy) {
  const number = entry.source?.number ?? 0;
  const order = policy.order.indexOf(number);
  const label = policy.labels.findIndex((name) => entry.github?.labels.includes(name));
  const reason =
    order >= 0
      ? `explicit position ${order + 1}`
      : label >= 0
        ? `label ${policy.labels[label]}`
        : "issue number";
  const waiting = githubWaiting(entry);
  return {
    number,
    waiting: Number(!!waiting),
    weight: order >= 0 ? order : policy.order.length + (label >= 0 ? label : policy.labels.length),
    reason: waiting ? `waiting, ${reason}` : reason,
  };
}

export function prioritize(queue: Backlog, policy: GithubPolicy) {
  for (const phase of queue.phases) {
    const movable = phase.entries.filter((entry) => entry.github && !entry.github.pinned);
    const ranked = movable
      .map((entry) => ({ entry, ...rank(entry, policy) }))
      .sort((a, b) => a.waiting - b.waiting || a.weight - b.weight || a.number - b.number);
    let index = 0;
    phase.entries = phase.entries.map((entry) => {
      if (!entry.github || entry.github.pinned) return entry;
      const next = ranked[index++];
      if (!next?.entry.github) throw new Error("Missing ranked entry");
      next.entry.github.priority = `${phase.key}, ${next.reason}`;
      return next.entry;
    });
  }
}

function describe(previous: BacklogEntry | undefined, entry: BacklogEntry) {
  if (!previous) return "imported";
  const changes: string[] = [];
  if (previous.source?.state !== entry.source?.state)
    changes.push(entry.source?.state === "open" ? "reopened" : "closed");
  if (previous.github?.contentHash !== entry.github?.contentHash) changes.push("review");
  if (githubWaiting(previous) !== githubWaiting(entry))
    changes.push(githubWaiting(entry) ? "waiting" : "unblocked");
  if (canonicalJson(previous.github?.pulls ?? []) !== canonicalJson(entry.github?.pulls ?? []))
    changes.push("linked PRs changed");
  if (previous.github?.priority !== entry.github?.priority) changes.push("priority changed");
  return changes.join(", ");
}

export function reconcileGithub(
  queue: Backlog,
  sync: GithubSync,
  issues: GithubIssue[],
  now: Date,
  conflict: (message: string) => never,
) {
  const existing = queue.phases.flatMap((phase) => phase.entries);
  const tracked = existing.filter((entry) => entry.source?.repository === sync.repository);
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
  if (
    byNumber.size !== issues.length ||
    new Set(issues.map((issue) => issue.issueId)).size !== issues.length
  )
    conflict("Duplicate GitHub observation.");
  for (const entry of tracked) {
    const issue = entry.source && byNumber.get(entry.source.number);
    if (
      !issue ||
      (entry.github &&
        (issue.issueId !== entry.github.issueId ||
          Date.parse(issue.updatedAt) < Date.parse(entry.github.updatedAt)))
    )
      conflict("Missing, replaced or outdated GitHub issue. Rescan after checking access.");
  }
  const keys = new Set(existing.map((entry) => entry.key));
  const imports: { issue: GithubIssue; key: string }[] = [];
  for (const issue of issues) {
    if (issue.state !== "open" || tracked.some((entry) => entry.source?.number === issue.number))
      continue;
    const base = `gh-${issue.number}`;
    let key = base;
    for (let suffix = 2; keys.has(key); suffix++) key = `${base}-${suffix}`;
    imports.push({ issue, key });
  }
  return {
    imports,
    apply() {
      const entries = queue.phases.flatMap((phase) => phase.entries);
      const before = new Map(existing.map((entry) => [entry.key, structuredClone(entry)]));
      for (const entry of entries) {
        if (entry.source?.repository !== sync.repository) continue;
        const issue = byNumber.get(entry.source.number);
        if (!issue) conflict("Missing GitHub issue.");
        const { number, title, state, ...observation } = issue;
        const prior = entry.github;
        const manual = !prior && before.has(entry.key);
        const ambiguous =
          !prior &&
          (keys.has(`gh-${number}`) ||
            existing.some((item) => !item.source && item.title === title));
        const review =
          prior?.review ??
          (manual || ambiguous
            ? "match"
            : prior && prior.contentHash !== issue.contentHash
              ? "scope"
              : null);
        entry.github = {
          ...observation,
          pinned: prior?.pinned ?? manual,
          review,
          priority: prior?.priority ?? "pinned",
        };
        entry.source.state = state;
        entry.source.checkedAt = now.toISOString();
        entry.title = title;
      }
      prioritize(queue, sync.policy);
      sync.changes = [];
      for (const entry of queue.phases.flatMap((phase) => phase.entries)) {
        if (!entry.github) continue;
        const reason = describe(before.get(entry.key), entry);
        if (reason) sync.changes.push({ key: entry.key, reason });
      }
    },
  };
}
