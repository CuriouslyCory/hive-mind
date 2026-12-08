import type { KeyringBinding } from "./keychain-binding.ts";
import {
  type CredentialFailure,
  type CredentialStore,
  DEFAULT_SERVICE,
  type DeleteResult,
  failure,
  type GetResult,
  type SetResult,
} from "./types.ts";

export interface KeychainStoreOptions {
  service?: string;
  loadBinding?: () => KeyringBinding | null;
}

export function createKeychainStore(options: KeychainStoreOptions = {}): CredentialStore {
  const service = options.service ?? DEFAULT_SERVICE;
  let binding: KeyringBinding | null | undefined;

  const entry = async (origin: string) => {
    if (binding === undefined) {
      const load =
        options.loadBinding ?? (await import("./keychain-binding.ts")).loadKeyringBinding;
      binding = load();
    }
    return binding ? new binding.Entry(service, origin) : null;
  };

  const call = async <T>(
    origin: string,
    action: string,
    use: (item: NonNullable<Awaited<ReturnType<typeof entry>>>) => T,
  ): Promise<T | CredentialFailure> => {
    let item: Awaited<ReturnType<typeof entry>>;
    try {
      item = await entry(origin);
    } catch (error) {
      return failure("unavailable", `cannot load the Keychain addon: ${(error as Error).message}`);
    }
    if (!item) return failure("unavailable", "this build has no Keychain support");
    try {
      return use(item);
    } catch (error) {
      return failure("error", `Keychain ${action} failed: ${(error as Error).message}`);
    }
  };

  const get = (origin: string): Promise<GetResult | CredentialFailure> =>
    call(origin, "read", (item): GetResult => {
      const secret = item.getPassword();
      return typeof secret === "string" && secret !== ""
        ? { ok: true, found: true, secret }
        : { ok: true, found: false };
    });

  const set = (origin: string, secret: string): Promise<SetResult | CredentialFailure> =>
    call(origin, "write", (item): SetResult => {
      item.setPassword(secret);
      return { ok: true };
    });

  const remove = (origin: string): Promise<DeleteResult | CredentialFailure> =>
    call(
      origin,
      "delete",
      (item): DeleteResult => ({ ok: true, deleted: item.deleteCredential() }),
    );

  return { id: "keychain", promptCapable: true, get, set, delete: remove };
}
