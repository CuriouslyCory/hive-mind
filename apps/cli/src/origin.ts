import { DEFAULT_ORIGIN } from "./build-info.ts";
import { CLI_ERROR_CODES, CliError } from "./errors.ts";

export type OriginSource = "flag" | "env" | "default";

export interface ResolvedOrigin {
  origin: string;
  source: OriginSource;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type OriginCheck = { ok: true; origin: string } | { ok: false; reason: string };

export function checkOrigin(input: string): OriginCheck {
  const fail = (reason: string): OriginCheck => ({ ok: false, reason });
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f || input[index] === "\\") {
      return fail("it contains whitespace, a control character or a backslash");
    }
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail("it is not an absolute URL such as https://hive.example");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return fail("only https:// (or http:// for localhost) is supported");
  }
  if (url.username !== "" || url.password !== "" || /^[a-z]+:\/\/[^/?#]*@/i.test(input)) {
    return fail("it must not contain a user name or password");
  }
  if (url.search !== "" || url.hash !== "" || input.includes("?") || input.includes("#")) {
    return fail("it must not contain a query or fragment");
  }
  if (url.pathname !== "/") return fail("it must not contain a path");
  if (url.hostname.endsWith(".")) return fail("its host must not end with a dot");
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
    return fail("plain http is only allowed for localhost, 127.0.0.1 and [::1]; use https");
  }
  return { ok: true, origin: url.origin };
}

export function normalizeOrigin(input: string, label = "server"): string {
  const result = checkOrigin(input);
  if (result.ok) return result.origin;
  throw new CliError(
    CLI_ERROR_CODES.invalidServer,
    `The ${label} is not a valid backend origin: ${result.reason}.`,
    {
      hint: "Use an origin like https://hive.example (no path), or http://localhost:3000 for local development.",
    },
  );
}

export function resolveOrigin(options: {
  flag?: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  defaultOrigin?: string;
}): ResolvedOrigin {
  if (options.flag !== undefined) {
    return { origin: normalizeOrigin(options.flag, "--server value"), source: "flag" };
  }
  const fromEnv = options.env.HIVEMIND_URL;
  if (fromEnv !== undefined && fromEnv !== "") {
    return { origin: normalizeOrigin(fromEnv, "HIVEMIND_URL value"), source: "env" };
  }
  return {
    origin: normalizeOrigin(options.defaultOrigin ?? DEFAULT_ORIGIN, "built-in default server"),
    source: "default",
  };
}
