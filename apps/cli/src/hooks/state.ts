import { createHash } from "node:crypto";
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { evidenceUrlSchema, idSchema, stepRefSchema } from "@hivemind/contract";
import { z } from "zod";
import type { Env } from "../command.ts";
import { configDir } from "../credentials/file.ts";
import { ensurePrivateDir, readFileNoFollow, withLock, writeFileAtomic } from "../fs-safe.ts";

const opaque = z.string().min(1).max(512);
const pid = z.int().min(2).max(2147483647);
const harness = z.enum(["codex", "claude-code", "antigravity", "fixture"]);
export const metadataSchema = z.object({
  focus: z.enum(["coding", "review", "testing", "planning", "research"]).optional(),
  update: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("verification"),
        result: z.enum(["passed", "failed", "inconclusive"]),
        url: evidenceUrlSchema,
      }),
      z.strictObject({ kind: z.literal("artifact"), url: evidenceUrlSchema }),
    ])
    .optional(),
  assignment: z
    .strictObject({
      id: idSchema.optional(),
      target: z.union([
        stepRefSchema,
        z.literal("next"),
        z.strictObject({
          issue: z.int().positive(),
          step: z.enum(["plan", "implement"]).optional(),
        }),
      ]),
    })
    .optional(),
});
export const signalSchema = metadataSchema.extend({
  event: z.enum(["start", "resume", "activity", "idle", "stop", "end"]),
  harness,
  runId: opaque,
  childId: opaque.optional(),
  threadId: opaque.optional(),
  pid,
  sequence: z.int().nonnegative(),
});

export type HookSignal = z.infer<typeof signalSchema>;

export function digest(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const runSchema = z.strictObject({
  target: digestSchema,
  adapter: z.enum(["codex", "claude-code", "antigravity"]).optional(),
  principal: digestSchema.nullable(),
  sessionId: idSchema,
  confirmed: z.boolean().default(false),
  briefed: z.boolean().optional(),
  pendingFocus: z.boolean().optional(),
  lastEventKey: digestSchema.optional(),
  idleSince: z.int().optional(),
  agent: z.string().max(120),
  intent: z.string().max(120),
  pid,
  birth: digestSchema,
  worker: pid.nullable(),
  sequence: z.int(),
  status: z.enum(["active", "idle"]),
  activities: z.int().nonnegative(),
  nextAt: z.int(),
  phase: z.enum(["starting", "live", "ending", "ended", "abandoned", "ignored"]),
  summary: z.string().max(3072).nullable(),
  degraded: z.string().max(64).nullable(),
});

export type Run = z.infer<typeof runSchema>;

export async function runStore(env: Env, key: string) {
  const base = configDir(env);
  const dir = join(base, "runs");
  const path = join(dir, `${digestSchema.parse(key)}.json`);
  await ensurePrivateDir(base, { create: true });
  await ensurePrivateDir(dir, { create: true });

  async function read() {
    const data = await readFileNoFollow(path, {
      maxBytes: 8192,
      requireOwner: true,
      requirePrivate: true,
    });
    return data && runSchema.parse(JSON.parse(data.toString("utf8")));
  }

  function save(run: Run) {
    return writeFileAtomic(path, JSON.stringify(runSchema.parse(run)), 0o600);
  }

  async function insert(run: Run) {
    await withLock(
      join(dir, "capacity.lock"),
      async () => {
        const files = (await readdir(dir)).filter((name) => /^[a-f0-9]{64}\.json$/.test(name));
        if (files.length >= 512) {
          const cutoff = Date.now() - 24 * 3600_000;
          const expired = await Promise.all(
            files.map(async (name) => {
              const file = join(dir, name);
              return (await stat(file)).mtimeMs < cutoff ? file : null;
            }),
          );
          const oldest = expired.find((file) => file !== null);
          if (!oldest) throw new Error("Run storage full");
          await unlink(oldest);
        }
        await save(run);
      },
      { timeoutMs: 500 },
    );
  }

  return {
    read,
    save,
    insert,
    locked: <T>(fn: () => Promise<T>) => withLock(`${path}.lock`, fn, { timeoutMs: 5200 }),
  };
}

export type RunStore = Awaited<ReturnType<typeof runStore>>;
