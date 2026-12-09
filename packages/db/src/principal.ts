import type { CreatorKind, SessionOwnerKind } from "./schema/coordination.ts";

export type Principal = { kind: "user"; userId: string } | { kind: "project_key"; keyId: string };

export type Actor = (Principal & { sessionId?: string | null }) | { kind: "system" };

export function creatorColumns(principal: Principal): {
  createdByKind: CreatorKind;
  createdByUserId: string | null;
  createdByKeyId: string | null;
} {
  return principal.kind === "user"
    ? { createdByKind: "user", createdByUserId: principal.userId, createdByKeyId: null }
    : { createdByKind: "project_key", createdByUserId: null, createdByKeyId: principal.keyId };
}

export function sessionOwnerColumns(principal: Principal): {
  ownerKind: SessionOwnerKind;
  userId: string | null;
  keyId: string | null;
} {
  return principal.kind === "user"
    ? { ownerKind: "user", userId: principal.userId, keyId: null }
    : { ownerKind: "key", userId: null, keyId: principal.keyId };
}

export function sessionOwner(row: {
  ownerKind: SessionOwnerKind;
  userId: string | null;
  keyId: string | null;
}): Principal {
  if (row.ownerKind === "user" && row.userId) return { kind: "user", userId: row.userId };
  if (row.ownerKind === "key" && row.keyId) return { kind: "project_key", keyId: row.keyId };
  throw new Error("Session row has no owner.");
}

export function samePrincipal(a: Principal, b: Principal): boolean {
  if (a.kind === "user") return b.kind === "user" && a.userId === b.userId;
  return b.kind === "project_key" && a.keyId === b.keyId;
}
