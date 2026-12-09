import { createApiHandler } from "../../../../../../../server/api/router";
import { auth } from "../../../../../../../server/auth";
import { getDb } from "../../../../../../../server/db";

export const maxDuration = 60;

export const GET = createApiHandler(() => ({ auth, db: getDb() }));
