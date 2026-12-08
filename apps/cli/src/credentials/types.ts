export type CredentialStoreId = "keychain" | "libsecret" | "file";

export type CredentialFailureReason = "unavailable" | "timeout" | "error";

export interface CredentialFailure {
  ok: false;
  reason: CredentialFailureReason;
  message: string;
}

export type GetResult = { ok: true; found: true; secret: string } | { ok: true; found: false };
export type SetResult = { ok: true };
export type DeleteResult = { ok: true; deleted: boolean };

export interface CredentialStore {
  readonly id: CredentialStoreId;
  readonly promptCapable: boolean;
  get(origin: string): Promise<GetResult | CredentialFailure>;
  set(origin: string, secret: string): Promise<SetResult | CredentialFailure>;
  delete(origin: string): Promise<DeleteResult | CredentialFailure>;
}

export function failure(reason: CredentialFailureReason, message: string): CredentialFailure {
  return { ok: false, reason, message };
}

export const DEFAULT_SERVICE = "hivemind";
