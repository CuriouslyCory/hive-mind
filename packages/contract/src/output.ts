import { z } from "zod";
import { EXIT_CODES, type ExitCode, exitCodeForErrorCode } from "./errors.ts";

export const OUTPUT_SCHEMA_VERSION = 1;

export const commandNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z-]*(?: [a-z][a-z-]*)*$/);

export const cliErrorSchema = z.strictObject({
  code: z
    .string()
    .max(64)
    .regex(/^[A-Z][A-Z0-9_]*$/),
  message: z.string().max(4096),
});

export type CliError = z.infer<typeof cliErrorSchema>;

export function cliSuccessEnvelopeSchema<T extends z.ZodType>(data: T) {
  return z.strictObject({
    schemaVersion: z.literal(OUTPUT_SCHEMA_VERSION),
    command: commandNameSchema,
    ok: z.literal(true),
    data,
  });
}

export const cliErrorEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(OUTPUT_SCHEMA_VERSION),
  command: commandNameSchema,
  ok: z.literal(false),
  error: cliErrorSchema,
});

export function cliEnvelopeSchema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("ok", [cliSuccessEnvelopeSchema(data), cliErrorEnvelopeSchema]);
}

export const anyCliEnvelopeSchema = cliEnvelopeSchema(z.unknown());

export type CliSuccessEnvelope<T> = {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: string;
  ok: true;
  data: T;
};

export type CliErrorEnvelope = z.infer<typeof cliErrorEnvelopeSchema>;

export type CliEnvelope<T> = CliSuccessEnvelope<T> | CliErrorEnvelope;

export function successEnvelope<T>(command: string, data: T): CliSuccessEnvelope<T> {
  return { schemaVersion: OUTPUT_SCHEMA_VERSION, command, ok: true, data };
}

export function errorEnvelope(command: string, error: CliError): CliErrorEnvelope {
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command,
    ok: false,
    error: { code: error.code, message: error.message },
  };
}

export function exitCodeForEnvelope(envelope: CliEnvelope<unknown>): ExitCode {
  return envelope.ok ? EXIT_CODES.ok : exitCodeForErrorCode(envelope.error.code);
}
