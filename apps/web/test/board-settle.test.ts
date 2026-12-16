import { describe, expect, it } from "vitest";
import { settleAction, UNANSWERED } from "../src/app/(app)/_components/settle-action";

describe("settleAction", () => {
  it("passes a Server Function's result through", async () => {
    const result = await settleAction(async () => ({ ok: true as const, revision: 2 }));
    expect(result).toEqual({ ok: true, revision: 2 });
  });

  it("turns a request that never answers into a retryable failure", async () => {
    const result = await settleAction(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(result).toBe(UNANSWERED);
    expect(result).toMatchObject({ ok: false, kind: "error" });
  });
});
