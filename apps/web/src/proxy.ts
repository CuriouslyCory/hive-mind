import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_PREFIX } from "./lib/auth-config";
import { signInPath } from "./lib/return-path";
import { homeHref, parseHomeParams } from "./server/dashboard/home-params";

function isHomeState(searchParams: URLSearchParams): boolean {
  const params: Record<string, string[]> = {};
  for (const [key, value] of searchParams) {
    params[key] = [...(params[key] ?? []), value];
  }
  return homeHref(parseHomeParams(params)) !== "/";
}

export function proxy(request: NextRequest) {
  if (getSessionCookie(request, { cookiePrefix: AUTH_COOKIE_PREFIX })) {
    return NextResponse.next();
  }
  const { pathname, search, searchParams } = request.nextUrl;
  if (pathname === "/" && !isHomeState(searchParams)) {
    const landing = request.nextUrl.clone();
    landing.pathname = "/welcome";
    return NextResponse.rewrite(landing);
  }
  return NextResponse.redirect(new URL(signInPath(`${pathname}${search}`), request.url));
}

export const config = {
  matcher: ["/((?!api(?:/|$)|_next/|sign-in(?:/|$)|welcome(?:/|$)|.*\\.[^/]+$).*)"],
};
