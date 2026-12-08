export type CommentCounts = Record<string, number>;

export interface RatchetChange {
  path: string;
  allowed: number;
  actual: number;
}

export interface RatchetResult {
  grown: RatchetChange[];
  shrunk: RatchetChange[];
}

export function compareCounts(baseline: CommentCounts, actual: CommentCounts): RatchetResult {
  const grown: RatchetChange[] = [];
  const shrunk: RatchetChange[] = [];
  const paths = [...new Set([...Object.keys(baseline), ...Object.keys(actual)])].sort();
  for (const path of paths) {
    const allowed = baseline[path] ?? 0;
    const count = actual[path] ?? 0;
    if (count > allowed) grown.push({ path, allowed, actual: count });
    else if (count < allowed) shrunk.push({ path, allowed, actual: count });
  }
  return { grown, shrunk };
}

export function serializeBaseline(counts: CommentCounts): string {
  const sorted = Object.fromEntries(
    Object.entries(counts)
      .filter(([, count]) => count > 0)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

export function parseBaseline(text: string): CommentCounts {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("the comment baseline must be a JSON object of path to count");
  }
  const counts: CommentCounts = {};
  for (const [path, count] of Object.entries(value)) {
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      throw new Error(`the comment baseline has a bad count for ${path}`);
    }
    counts[path] = count;
  }
  return counts;
}
