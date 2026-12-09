import { CLI_ERROR_CODES, CliError } from "../errors.ts";
import { registerSecret } from "../redact.ts";
import {
  configDir,
  createFileStore,
  type FileCredentialStore,
  type FileEntry,
  type OsStoreId,
} from "./file.ts";
import { isInteractive, type SelectStoresOptions, selectStores } from "./index.ts";
import type { CredentialFailure, CredentialStore } from "./types.ts";

export type CredentialSource = "env" | "keychain" | "libsecret" | "file";

export interface ResolvedCredential {
  origin: string;
  token: string;
  source: CredentialSource;
}

export interface SaveResult {
  store: "keychain" | "libsecret" | "file";
  warnings: string[];
}

export interface RemoveResult {
  removed: boolean;
  token: string | null;
  warnings: string[];
  skipped: OsStoreId[];
}

export interface CredentialManager {
  resolve(origin: string): Promise<ResolvedCredential | null>;
  require(origin: string): Promise<ResolvedCredential>;
  readStored(origin: string): Promise<ResolvedCredential | null>;
  checkReplaceable(origin: string): Promise<void>;
  save(origin: string, token: string): Promise<SaveResult>;
  remove(origin: string): Promise<RemoveResult>;
}

export interface CredentialManagerOptions {
  env?: Readonly<Record<string, string | undefined>>;
  interactive?: boolean;
  platform?: NodeJS.Platform;
  file?: FileCredentialStore;
  factories?: SelectStoresOptions["factories"];
}

const STORE_LABELS: Record<OsStoreId, string> = {
  keychain: "the macOS Keychain",
  libsecret: "the Secret Service (libsecret)",
};

export function isWellFormedToken(token: string): boolean {
  if (token.length > 4096) return false;
  for (let index = 0; index < token.length; index++) {
    const code = token.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function storeError(message: string, hint?: string): CliError {
  return new CliError(CLI_ERROR_CODES.credentialStore, message, { hint });
}

interface TerminalRequired {
  terminalRequired: OsStoreId;
}

function terminalRequiredError(
  origin: string,
  store: OsStoreId,
  action: "replace" | "remove",
): CliError {
  const where = `Your login for ${origin} is kept in ${STORE_LABELS[store]}, which hivemind only opens from an interactive terminal`;
  return action === "remove"
    ? new CliError(
        CLI_ERROR_CODES.terminalRequired,
        `${where}, so it was neither revoked nor deleted. Nothing was changed.`,
        { hint: "Run 'hivemind logout' in a terminal: it revokes the login and deletes it." },
      )
    : new CliError(
        CLI_ERROR_CODES.terminalRequired,
        `${where}. Replacing it here could neither revoke nor delete it, so nothing was changed.`,
        {
          hint: "Run 'hivemind logout' in a terminal first, then log in again here. For scripts and agents, HIVEMIND_TOKEN set to a Project key ('hivemind key create') needs no login.",
        },
      );
}

function osStoreFor(platform: NodeJS.Platform): OsStoreId | null {
  if (platform === "darwin") return "keychain";
  if (platform === "linux") return "libsecret";
  return null;
}

async function rollBack(
  store: CredentialStore & { id: OsStoreId },
  origin: string,
  previous: string | null,
  failed: CredentialFailure,
): Promise<CredentialFailure> {
  const undone = previous !== null ? await store.set(origin, previous) : await store.delete(origin);
  if (undone.ok || previous === null) return failed;
  return {
    ...failed,
    message: `${failed.message}; the previous login in ${STORE_LABELS[store.id]} could not be restored either (${undone.message}), so run 'hivemind login' again`,
  };
}

export function createCredentialManager(options: CredentialManagerOptions = {}): CredentialManager {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const interactive = options.interactive ?? isInteractive();
  const file = options.file ?? createFileStore({ dir: configDir(env) });
  const osStores = selectStores({
    platform,
    interactive,
    factories: { ...options.factories, file: () => file },
  }).filter((store): store is CredentialStore & { id: OsStoreId } => store.id !== "file");
  const platformStore = osStoreFor(platform);
  const skipped: OsStoreId[] = !interactive && platformStore ? [platformStore] : [];

  const refusedStore = (entry: FileEntry | null): OsStoreId | null =>
    !interactive && entry !== null && "store" in entry ? entry.store : null;

  const checkReplaceable = async (origin: string): Promise<void> => {
    const index = await file.readEntry(origin);
    const store = index.ok ? refusedStore(index.entry) : null;
    if (store !== null) throw terminalRequiredError(origin, store, "replace");
  };

  const readStored = async (origin: string): Promise<ResolvedCredential | null> => {
    const index = await file.readEntry(origin, { forSecret: true });
    if (!index.ok) throw storeError(`Cannot read stored credentials: ${index.message}`);
    const entry = index.entry;
    if (entry === null) return null;
    if ("token" in entry) {
      registerSecret(entry.token);
      return { origin, token: entry.token, source: "file" };
    }
    const label = STORE_LABELS[entry.store];
    const store = osStores.find((candidate) => candidate.id === entry.store);
    if (!store) {
      throw new CliError(
        "UNAUTHORIZED",
        `Your login for ${origin} is kept in ${label}, which hivemind only reads from an interactive terminal.`,
        {
          hint: "Run the command in a terminal, or set HIVEMIND_TOKEN (for example to a Project key from 'hivemind key create').",
        },
      );
    }
    const result = await store.get(origin);
    if (!result.ok) {
      throw storeError(
        `Your login for ${origin} is kept in ${label}, which failed: ${result.message}`,
        "Unlock or start your keyring, or run 'hivemind login' again.",
      );
    }
    if (!result.found) return null;
    registerSecret(result.secret);
    return { origin, token: result.secret, source: entry.store };
  };

  const resolve = async (origin: string): Promise<ResolvedCredential | null> => {
    const fromEnv = env.HIVEMIND_TOKEN;
    if (fromEnv !== undefined && fromEnv !== "") {
      registerSecret(fromEnv);
      if (!isWellFormedToken(fromEnv)) {
        throw new CliError(
          "UNAUTHORIZED",
          "HIVEMIND_TOKEN is malformed: it contains whitespace, control or non-ASCII characters.",
          {
            hint: "Set it to the exact token, or unset it to use your stored login.",
          },
        );
      }
      return { origin, token: fromEnv, source: "env" };
    }
    return readStored(origin);
  };

  const require = async (origin: string): Promise<ResolvedCredential> => {
    const credential = await resolve(origin);
    if (credential) return credential;
    throw new CliError("UNAUTHORIZED", `Not logged in to ${origin}.`, {
      hint: interactive
        ? "Run 'hivemind login'."
        : "Run 'hivemind login', or set HIVEMIND_TOKEN (for example to a Project key from 'hivemind key create').",
    });
  };

  const save = async (origin: string, token: string): Promise<SaveResult> => {
    if (!isWellFormedToken(token) || token === "")
      throw storeError("Refusing to store a malformed token.");
    registerSecret(token);
    const result = await file.transact(
      origin,
      async (entry, write): Promise<SaveResult | CredentialFailure | TerminalRequired> => {
        const refused = refusedStore(entry);
        if (refused !== null) return { terminalRequired: refused };
        const warnings: string[] = [];
        for (const store of osStores) {
          let previous: string | null = null;
          if (entry !== null && "store" in entry && entry.store === store.id) {
            const current = await store.get(origin);
            if (current.ok && current.found) {
              registerSecret(current.secret);
              previous = current.secret;
            }
          }
          const stored = await store.set(origin, token);
          if (stored.ok) {
            const written = await write({ store: store.id });
            if (written) return rollBack(store, origin, previous, written);
            return { store: store.id, warnings };
          }
          if (stored.reason === "error") return stored;
          warnings.push(
            `${STORE_LABELS[store.id]} is ${stored.reason === "timeout" ? "not responding" : "unavailable"} (${stored.message}); storing the login in ${file.path} instead.`,
          );
        }
        return (await write({ token })) ?? { store: "file", warnings };
      },
    );
    if ("terminalRequired" in result)
      throw terminalRequiredError(origin, result.terminalRequired, "replace");
    if ("ok" in result) throw storeError(`Cannot store the login for ${origin}: ${result.message}`);
    return result;
  };

  const remove = async (origin: string): Promise<RemoveResult> => {
    const result = await file.transact(
      origin,
      async (entry, write): Promise<RemoveResult | CredentialFailure | TerminalRequired> => {
        const refused = refusedStore(entry);
        if (refused !== null) return { terminalRequired: refused };
        let token: string | null = entry && "token" in entry ? entry.token : null;
        if (entry !== null && "store" in entry) {
          const current = await osStores.find((store) => store.id === entry.store)?.get(origin);
          if (current?.ok && current.found) token = current.secret;
        }
        if (entry !== null) {
          const written = await write(null);
          if (written) return written;
        }
        const warnings: string[] = [];
        for (const store of osStores) {
          const deleted = await store.delete(origin);
          if (!deleted.ok) {
            warnings.push(
              `Could not remove the copy in ${STORE_LABELS[store.id]} (${deleted.message}); it is no longer used.`,
            );
          }
        }
        if (token !== null) registerSecret(token);
        return { removed: entry !== null, token, warnings, skipped };
      },
    );
    if ("terminalRequired" in result)
      throw terminalRequiredError(origin, result.terminalRequired, "remove");
    if ("ok" in result)
      throw storeError(`Cannot remove the login for ${origin}: ${result.message}`);
    return result;
  };

  return { resolve, require, readStored, checkReplaceable, save, remove };
}
