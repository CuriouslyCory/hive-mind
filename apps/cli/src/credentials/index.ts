import { createFileStore, type FileStoreOptions } from "./file.ts";
import { createKeychainStore, type KeychainStoreOptions } from "./keychain.ts";
import { createLibsecretStore, type LibsecretStoreOptions } from "./libsecret.ts";
import type { CredentialStore } from "./types.ts";

export { configDir, createFileStore } from "./file.ts";
export { createKeychainStore } from "./keychain.ts";
export { createLibsecretStore } from "./libsecret.ts";
export * from "./types.ts";

export function isInteractive(
  streams: { stdin: { isTTY?: boolean }; stderr: { isTTY?: boolean } } = process,
): boolean {
  return streams.stdin.isTTY === true && streams.stderr.isTTY === true;
}

export interface SelectStoresOptions {
  platform?: NodeJS.Platform;
  interactive?: boolean;
  factories?: {
    keychain?: (options?: KeychainStoreOptions) => CredentialStore;
    libsecret?: (options?: LibsecretStoreOptions) => CredentialStore;
    file?: (options?: FileStoreOptions) => CredentialStore;
  };
}

export function selectStores(options: SelectStoresOptions = {}): CredentialStore[] {
  const platform = options.platform ?? process.platform;
  const interactive = options.interactive ?? isInteractive();
  const make = {
    keychain: options.factories?.keychain ?? createKeychainStore,
    libsecret: options.factories?.libsecret ?? createLibsecretStore,
    file: options.factories?.file ?? createFileStore,
  };

  const stores: CredentialStore[] = [];
  if (interactive && platform === "darwin") stores.push(make.keychain());
  if (interactive && platform === "linux") stores.push(make.libsecret());
  stores.push(make.file());
  return stores;
}
