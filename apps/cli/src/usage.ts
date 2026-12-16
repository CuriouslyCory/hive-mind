import { randomUUID } from "node:crypto";
import { type RecordUsageInput, TOKEN_ENCODING } from "@hivemind/contract";
import type { HivemindApi } from "./client.ts";

export interface UsageSample {
  projectId: string;
  sessionId?: string;
  source: RecordUsageInput["source"];
  contextText?: string;
  reportText?: string;
  overlaps?: number;
  heldSteps?: number;
  handoffs?: number;
  avoided?: RecordUsageInput["avoided"];
}

export async function recordUsage(api: HivemindApi, sample: UsageSample, stdout: string) {
  const { countTokens } = await import("gpt-tokenizer/encoding/o200k_base");
  const tokens = (text: string) => countTokens(text, { disallowedSpecial: new Set() });
  await api.orpc.projects.usage.record(
    {
      id: sample.projectId,
      measurementId: randomUUID(),
      sessionId: sample.sessionId,
      source: sample.source,
      encoding: TOKEN_ENCODING,
      contextTokens: tokens(sample.contextText ?? stdout),
      reportTokens: tokens(sample.reportText ?? ""),
      overlaps: sample.overlaps ?? 0,
      heldSteps: sample.heldSteps ?? 0,
      handoffs: sample.handoffs ?? 0,
      avoided: sample.avoided,
    },
    { signal: AbortSignal.timeout(750) },
  );
}
