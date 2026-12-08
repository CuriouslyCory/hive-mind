export const RETURN_TO_PARAM = "returnTo";

const MAX_RETURN_PATH_LENGTH = 512;

const PARSE_BASE = "https://return-path.invalid";

export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_RETURN_PATH_LENGTH) return null;
  if (!/^\/(?![/\\])/.test(value) || /[\s\\\p{Cc}]/u.test(value)) return null;

  let url: URL;
  try {
    url = new URL(value, PARSE_BASE);
  } catch {
    return null;
  }
  if (url.origin !== PARSE_BASE) return null;

  if (/%(?:2f|5c)/i.test(url.pathname)) return null;
  const path = url.pathname;
  if (path === "/sign-in" || path.startsWith("/sign-in/")) return null;
  if (path === "/api" || path.startsWith("/api/")) return null;
  return `${path}${url.search}`;
}

export function signInPath(returnPath: string): "/sign-in" | `/sign-in?${string}` {
  const safe = safeReturnPath(returnPath);
  if (!safe || safe === "/") return "/sign-in";
  return `/sign-in?${new URLSearchParams({ [RETURN_TO_PARAM]: safe })}`;
}
