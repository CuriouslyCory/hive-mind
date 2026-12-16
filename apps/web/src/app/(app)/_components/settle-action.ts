import type { BoardActionFailure } from "../../../server/dashboard/board-actions";

export const UNANSWERED: BoardActionFailure = {
  ok: false,
  kind: "error",
  message: "The server did not answer. Nothing you entered was discarded; try again.",
};

export async function settleAction<T>(request: () => Promise<T>): Promise<T | BoardActionFailure> {
  try {
    return await request();
  } catch {
    return UNANSWERED;
  }
}
