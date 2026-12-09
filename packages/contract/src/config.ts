import { z } from "zod";
import { idSchema } from "./common.ts";

export const CONFIG_FILENAME = ".hivemind.json";

export const MAX_CONFIG_BYTES = 16 * 1024;

export const CONFIG_VERSION = 1;

export const hivemindConfigSchema = z.strictObject({
  version: z.literal(CONFIG_VERSION),
  projectId: idSchema,
});

export type HivemindConfig = z.infer<typeof hivemindConfigSchema>;

export const CONFIG_ERROR_CODES = [
  "CONFIG_TOO_LARGE",
  "CONFIG_INVALID_JSON",
  "CONFIG_UNSUPPORTED_VERSION",
  "CONFIG_INVALID",
] as const;

export type ConfigErrorCode = (typeof CONFIG_ERROR_CODES)[number];

export type ConfigParseResult =
  | { ok: true; config: HivemindConfig }
  | { ok: false; error: { code: ConfigErrorCode; message: string } };

function failure(code: ConfigErrorCode, message: string): ConfigParseResult {
  return { ok: false, error: { code, message } };
}

export function parseHivemindConfig(contents: string | Uint8Array): ConfigParseResult {
  const size =
    typeof contents === "string"
      ? new TextEncoder().encode(contents).byteLength
      : contents.byteLength;
  if (size > MAX_CONFIG_BYTES) {
    return failure(
      "CONFIG_TOO_LARGE",
      `${CONFIG_FILENAME} is larger than ${MAX_CONFIG_BYTES} bytes.`,
    );
  }

  let value: unknown;
  try {
    const text =
      typeof contents === "string"
        ? contents
        : new TextDecoder("utf-8", { fatal: true }).decode(contents);
    value = JSON.parse(text);
  } catch {
    return failure("CONFIG_INVALID_JSON", `${CONFIG_FILENAME} is not valid UTF-8 JSON.`);
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const version: unknown = (value as Record<string, unknown>).version;
    if (Number.isInteger(version) && version !== CONFIG_VERSION) {
      return failure(
        "CONFIG_UNSUPPORTED_VERSION",
        `${CONFIG_FILENAME} has version ${String(version)}; this CLI supports version ${CONFIG_VERSION}. Upgrade the CLI.`,
      );
    }
  }

  const parsed = hivemindConfigSchema.safeParse(value);
  if (!parsed.success) {
    return failure(
      "CONFIG_INVALID",
      `${CONFIG_FILENAME} must be exactly { "version": 1, "projectId": "<uuid>" }.`,
    );
  }
  return { ok: true, config: parsed.data };
}

export function serializeHivemindConfig(config: HivemindConfig): string {
  const checked = hivemindConfigSchema.parse(config);
  return `${JSON.stringify({ version: checked.version, projectId: checked.projectId }, null, 2)}\n`;
}
