import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { signInPath } from "../lib/return-path";
import { type Auth, auth } from "./auth";

type LoginSessionResult = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

export interface SignedIn {
  user: LoginSessionResult["user"];
  loginSession: LoginSessionResult["session"];
}

export const getLoginSession = cache(async (): Promise<SignedIn | null> => {
  const requestHeaders = await headers();
  const result = await auth.api.getSession({ headers: requestHeaders });
  return result && { user: result.user, loginSession: result.session };
});

export const getFreshLoginSession = cache(async (): Promise<SignedIn | null> => {
  const requestHeaders = await headers();
  const result = await auth.api.getSession({
    headers: requestHeaders,
    query: { disableCookieCache: true },
  });
  return result && { user: result.user, loginSession: result.session };
});

export async function requireFreshLoginSession(returnPath = "/"): Promise<SignedIn> {
  const signedIn = await getFreshLoginSession();
  if (!signedIn) redirect(signInPath(returnPath));
  return signedIn;
}

export async function requireLoginSession(returnPath = "/"): Promise<SignedIn> {
  const signedIn = await getLoginSession();
  if (!signedIn) redirect(signInPath(returnPath));
  return signedIn;
}
