"use server";

import { getDb } from "../../../server/db";
import { requireTrackerAccess } from "../../../server/tracker-access";
import { executeTrackerAction, type TrackerActionResult } from "../../../server/tracker-action";

export async function runTrackerAction(
  command: string,
  input: unknown,
): Promise<TrackerActionResult> {
  await requireTrackerAccess();
  return executeTrackerAction(getDb(), command, input);
}
