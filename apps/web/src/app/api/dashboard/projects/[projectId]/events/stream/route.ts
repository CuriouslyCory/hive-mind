import { auth } from "../../../../../../../server/auth";
import { getDb } from "../../../../../../../server/db";
import { createDashboardEventStreamHandler } from "../../../../../../../server/realtime/dashboard-stream";

export const maxDuration = 60;

export const GET = createDashboardEventStreamHandler(() => ({ auth, db: getDb() }));
