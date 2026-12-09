import { trackerPageEnabled } from "@hivemind/tracker";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requireFreshLoginSession, type SignedIn } from "./login-session";

export async function requireTrackerAccess(returnPath = "/tracker"): Promise<SignedIn> {
  const host = (await headers()).get("host");
  if (!trackerPageEnabled(process.env.NODE_ENV, host, process.env.VERCEL_ENV)) notFound();
  return requireFreshLoginSession(returnPath);
}
