import { createApiHandler } from "../../../../server/api/router";
import { auth } from "../../../../server/auth";
import { getDb } from "../../../../server/db";

const handle = createApiHandler(() => ({ auth, db: getDb() }));

export { handle as DELETE, handle as GET, handle as PATCH, handle as POST };
