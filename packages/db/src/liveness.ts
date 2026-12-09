import { and, gt, inArray, type SQL } from "drizzle-orm";
import { agentSession, type SessionStatus } from "./schema/coordination.ts";

export const HEARTBEAT_INTERVAL_MS = 60_000;
export const SESSION_STALE_AFTER_MS = 5 * 60_000;
export const SESSION_ABANDONED_AFTER_MS = 30 * 60_000;
export const CLAIM_LEASE_MS = 5 * 60_000;

export const LIVE_SESSION_STATUSES = ["active", "idle"] as const satisfies readonly SessionStatus[];

export interface SessionLiveness {
  status: SessionStatus;
  lastHeartbeatAt: Date;
}

export function effectiveSessionStatus(session: SessionLiveness, now: Date): SessionStatus {
  if (session.status === "ended" || session.status === "abandoned") return session.status;
  const age = now.getTime() - session.lastHeartbeatAt.getTime();
  if (age >= SESSION_ABANDONED_AFTER_MS) return "abandoned";
  if (age >= SESSION_STALE_AFTER_MS) return "stale";
  return session.status;
}

export function isSessionLive(session: SessionLiveness, now: Date): boolean {
  const status = effectiveSessionStatus(session, now);
  return status === "active" || status === "idle";
}

export function isClaimUsable(
  claim: { leaseExpiresAt: Date | null },
  holder: SessionLiveness | null,
  now: Date,
): boolean {
  if (claim.leaseExpiresAt === null || holder === null) return false;
  return now.getTime() < claim.leaseExpiresAt.getTime() && isSessionLive(holder, now);
}

export function liveSessionCondition(now: Date): SQL {
  const staleBefore = new Date(now.getTime() - SESSION_STALE_AFTER_MS);
  return and(
    inArray(agentSession.status, [...LIVE_SESSION_STATUSES]),
    gt(agentSession.lastHeartbeatAt, staleBefore),
  ) as SQL;
}
