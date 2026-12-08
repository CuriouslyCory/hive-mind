import { encodeFeedCursor } from "@hivemind/contract";
import {
  type Db,
  type FeedPosition,
  type FeedSnapshotContext,
  withFeedSnapshot,
} from "@hivemind/db";

export interface DashboardSnapshot<T> {
  data: T;
  fence: FeedPosition;
}

export async function runDashboardSnapshot<T>(
  db: Db,
  fn: (context: FeedSnapshotContext) => Promise<T>,
): Promise<DashboardSnapshot<T>> {
  return withFeedSnapshot(db, async (context) => ({
    data: await fn(context),
    fence: context.fence,
  }));
}

export function projectFeedCursor(projectId: string, fence: FeedPosition): string {
  return encodeFeedCursor({ projectId, ...fence });
}
