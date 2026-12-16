import type { ApiClientOptions, HivemindApi, OriginFetch } from "./client.ts";
import type { Clock } from "./clock.ts";
import type { CredentialManager, ResolvedCredential } from "./credentials/manager.ts";
import type { ResolvedOrigin } from "./origin.ts";
import type { Reporter } from "./output.ts";
import type { Prompter } from "./prompt.ts";
import type { UsageSample } from "./usage.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export type OptionSpec =
  | { type: "string"; description: string; valueName?: string; short?: string }
  | { type: "boolean"; description: string; short?: string };

export interface ArgSpec {
  name: string;
  description: string;
  required?: boolean;
}

export type OptionValues = Readonly<Record<string, string | boolean | undefined>>;

export interface CommandResult<T = unknown> {
  usage?: UsageSample;
  data: T;
  human: readonly string[];
}

export interface ApiRequestOptions {
  signal?: AbortSignal;
  auth?: "required" | "none";
  credential?: ResolvedCredential;
  timeoutMs?: ApiClientOptions["timeoutMs"];
}

export interface OriginFetchOptions {
  credential: ResolvedCredential | null;
  timeoutMs?: number;
}

export interface CommandContext {
  readonly command: string;
  readonly options: OptionValues;
  readonly args: readonly string[];
  readonly json: boolean;
  readonly interactive: boolean;
  readonly cwd: string;
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  readonly signal: AbortSignal;
  readonly report: Reporter;
  readonly prompt: Prompter;
  readStdin(maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | null>;
  origin(): ResolvedOrigin;
  credentials(): CredentialManager;
  credential(): Promise<ResolvedCredential>;
  api(options?: ApiRequestOptions): Promise<HivemindApi>;
  originFetch(options: OriginFetchOptions): Promise<OriginFetch>;
  readonly clock: Clock;
  openUrl(url: string): Promise<boolean>;
}

export interface CommandDefinition {
  readonly name: string;
  readonly summary: string;
  readonly description?: string;
  readonly args?: readonly ArgSpec[];
  readonly options?: Readonly<Record<string, OptionSpec>>;
  readonly examples?: readonly string[];
  run(context: CommandContext): Promise<CommandResult>;
}
