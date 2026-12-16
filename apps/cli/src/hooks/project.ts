import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CommandContext } from "../command.ts";
import { configDir } from "../credentials/file.ts";
import { ensurePrivateDir, readFileNoFollow, writeFileAtomic } from "../fs-safe.ts";
import { findProjectConfig } from "../project-resolution.ts";
import { digest } from "./state.ts";

export type ManagedHarness = "codex" | "antigravity";

export async function harnessProject<Event extends string>(
  context: CommandContext,
  harness: ManagedHarness,
  eventNames: readonly [Event, ...Event[]],
) {
  const binding = await findProjectConfig({ cwd: context.cwd });
  if (!binding) return null;
  const base = configDir(context.env);
  const id = digest(context.origin().origin, binding.config.projectId);
  const disabledPath = join(base, `${harness}-${id}.disabled`);
  const receiptPath = join(base, `${harness}-${digest(id, binding.dir)}.json`);
  const receiptSchema = z.object({
    event: z.enum(eventNames),
    at: z.iso.datetime(),
    lastSuccess: z.iso.datetime().nullable(),
    degraded: z
      .string()
      .regex(/^[a-z-]{1,64}$/)
      .nullable(),
  });
  type Receipt = z.infer<typeof receiptSchema>;

  async function receipt(): Promise<Receipt | null> {
    const bytes = await readFileNoFollow(receiptPath, {
      maxBytes: 1024,
      requireOwner: true,
      requirePrivate: true,
    });
    return bytes && receiptSchema.parse(JSON.parse(bytes.toString("utf8")));
  }

  return {
    dir: binding.dir,
    async disabled() {
      return (await readFileNoFollow(disabledPath, { maxBytes: 1 })) !== null;
    },
    async setDisabled(disabled: boolean) {
      await ensurePrivateDir(base, { create: true });
      if (disabled) await writeFileAtomic(disabledPath, "1", 0o600);
      else await unlink(disabledPath);
    },
    receipt,
    async report(event: Event, degraded: string | null, confirmed: boolean) {
      await ensurePrivateDir(base, { create: true });
      const at = new Date().toISOString();
      const lastSuccess = confirmed ? at : ((await receipt())?.lastSuccess ?? null);
      const data: Receipt = { event, at, lastSuccess, degraded };
      await writeFileAtomic(receiptPath, JSON.stringify(data), 0o600);
    },
  };
}
