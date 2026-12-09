import { describe, expect, it } from "vitest";
import { compareCounts, parseBaseline, serializeBaseline } from "../src/ratchet.ts";

describe("compareCounts", () => {
  it("reports files that gained or lost comments against the baseline", () => {
    const result = compareCounts(
      { "a.ts": 2, "b.ts": 3, "gone.ts": 1 },
      { "a.ts": 2, "b.ts": 1, "new.ts": 1 },
    );
    expect(result.grown).toEqual([{ path: "new.ts", allowed: 0, actual: 1 }]);
    expect(result.shrunk).toEqual([
      { path: "b.ts", allowed: 3, actual: 1 },
      { path: "gone.ts", allowed: 1, actual: 0 },
    ]);
  });

  it("passes when counts match", () => {
    expect(compareCounts({ "a.ts": 1 }, { "a.ts": 1 })).toEqual({ grown: [], shrunk: [] });
  });
});

describe("baseline files", () => {
  it("serialise sorted, without zero counts, and parse back", () => {
    const text = serializeBaseline({ "b.ts": 1, "a.ts": 2, "c.ts": 0 });
    expect(text).toBe('{\n  "a.ts": 2,\n  "b.ts": 1\n}\n');
    expect(parseBaseline(text)).toEqual({ "a.ts": 2, "b.ts": 1 });
  });

  it("reject counts that are not non-negative integers", () => {
    expect(() => parseBaseline('{"a.ts": -1}')).toThrow(/bad count/);
    expect(() => parseBaseline("[]")).toThrow(/JSON object/);
  });
});
