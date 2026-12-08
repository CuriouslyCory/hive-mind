import type { CommandContext } from "../command.ts";
import type { ResolvedCredential } from "../credentials/manager.ts";
import { isCliError } from "../errors.ts";

export const SIGN_OUT_PATH = "/api/auth/sign-out";

export const STORE_DESCRIPTIONS = {
  keychain: "the macOS Keychain",
  libsecret: "the Secret Service (libsecret)",
  file: "the private credentials file",
  env: "HIVEMIND_TOKEN",
} as const;

export function hivemindTokenSet(env: Readonly<Record<string, string | undefined>>): boolean {
  return (env.HIVEMIND_TOKEN ?? "") !== "";
}

export async function revokeLoginToken(
  context: Pick<CommandContext, "originFetch">,
  credential: ResolvedCredential,
): Promise<string | null> {
  try {
    const fetch = await context.originFetch({ credential });
    const response = await fetch(SIGN_OUT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    await response.body?.cancel();
    if (response.ok || response.status === 401) return null;
    return `HTTP ${response.status}`;
  } catch (error) {
    return isCliError(error) ? error.message : String(error);
  }
}
