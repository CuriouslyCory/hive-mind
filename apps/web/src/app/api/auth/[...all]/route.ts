import { toNextJsHandler } from "better-auth/next-js";
import { auth, isClosedAuthPath } from "../../../../server/auth";

export const { GET, POST, PATCH, PUT, DELETE } = toNextJsHandler(async (request) =>
  isClosedAuthPath(new URL(request.url).pathname)
    ? new Response("Not Found", { status: 404 })
    : auth.handler(request),
);
