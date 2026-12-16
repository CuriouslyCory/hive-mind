import { join } from "node:path";
import { customScratchpadKeySchema, idSchema, type ScratchpadLinkInput } from "@hivemind/contract";
import { z } from "zod";
import type { HivemindApi } from "../client.ts";
import { usageError } from "../errors.ts";
import { readFileNoFollow } from "../fs-safe.ts";
import { redact } from "../redact.ts";
import { deliveryId } from "./assignment.ts";
import type { HookSignal } from "./state.ts";

const destinations = z.array(customScratchpadKeySchema).max(4).optional();
const routing = z.strictObject({
  projectId: idSchema,
  checkpoint: destinations,
  verification: destinations,
  artifact: destinations,
  commit: destinations,
});

type Update =
  | NonNullable<HookSignal["update"]>
  | { kind: "checkpoint"; text: string; taskId?: string; url?: string }
  | { kind: "commit"; hash: string };

export async function publish(
  api: HivemindApi,
  dir: string,
  projectId: string,
  sessionId: string,
  update: Update,
) {
  const file = await readFileNoFollow(join(dir, ".hivemind.routes.json"), {
    maxBytes: 4096,
    requireOwner: true,
  });
  if (!file) return [];
  const parsed = routing.safeParse(
    JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(file)),
  );
  if (!parsed.success || parsed.data.projectId !== projectId)
    throw usageError("Check .hivemind.routes.json and its Project ID.");
  const pads = new Set(parsed.data[update.kind]);
  const links: ScratchpadLinkInput[] = [{ kind: "session", sessionId }];
  if (update.kind === "checkpoint" && update.taskId)
    links.push({ kind: "task", taskId: update.taskId });
  if ("url" in update && update.url) {
    if (redact(update.url) !== update.url) throw usageError("Credential in evidence link.");
    links.push({ kind: "url", url: update.url });
  }
  const text =
    update.kind === "checkpoint"
      ? update.text
      : update.kind === "verification"
        ? `Verification ${update.result}`
        : update.kind === "commit"
          ? `Observed commit ${update.hash}`
          : "Linked artifact";
  return Promise.all(
    [...pads].map(async (padRef) => {
      const noteId = deliveryId("note", projectId, padRef, sessionId, update.kind, text, links);
      await api.appendScratchpadNote(projectId, { sessionId, padRef, noteId, text, links });
      return padRef;
    }),
  );
}
