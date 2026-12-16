import { BacklogError } from "./backlog.ts";
import { readBacklog } from "./backlog-read.ts";
import { withAuthorizedCoordinationLock } from "./coordination.ts";
import { createOnce } from "./creation.ts";
import { type EventPayloads, insertEvent } from "./event.ts";
import { creationFingerprint } from "./fingerprint.ts";
import type { Db } from "./index.ts";
import { loadOwnedSession, notLiveSessionConflict } from "./lifecycle.ts";
import { candidates, rankWork, replayBrief } from "./recommend.ts";
import { declareScopes, type OwnSessionInput } from "./scope-store.ts";
import { setSessionFocus } from "./session.ts";
import { claimTaskLocked, startTaskLocked } from "./task-claims.ts";

function conflict(message: string): never {
  throw new BacklogError("CONFLICT", message);
}

export function pickupWork(
  db: Db,
  input: OwnSessionInput & { requestId: string; target?: string },
) {
  const { projectId, sessionId, principal, requestId, target } = input;
  const fingerprint = creationFingerprint({ sessionId, target: target ?? null });
  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const { tx, now } = context;
    const loaded = await loadOwnedSession(tx, projectId, sessionId, principal, now);
    if (loaded.status !== "ok") return loaded;
    const notLive = notLiveSessionConflict(loaded.session);
    if (notLive) return notLive;
    const view = await readBacklog(context, projectId);
    const items = candidates(view);
    let picked: Awaited<ReturnType<typeof replayBrief>> | undefined;
    const receipt = await createOnce(
      tx,
      { kind: "pickup", projectId, id: requestId, principal, fingerprint },
      async (tx) => {
        if (target && !items.some((item) => item.ref === target))
          throw new BacklogError("NOT_FOUND", "Backlog step not found.");
        const { recommendations, noWork } = await rankWork(
          { tx, now },
          projectId,
          items,
          1,
          sessionId,
          target,
        );
        picked = recommendations[0];
        if (target && noWork) conflict(`${noWork.reason} ${noWork.nextCheck}`);
        if (picked) {
          const { step, entry } = picked;
          const action = { projectId, sessionId, principal, taskId: step.taskId };
          const claim = await claimTaskLocked({ tx, now }, action);
          if (claim.status !== "ok" || !claim.changed || !claim.task.leaseExpiresAt)
            conflict("Could not claim the selected Task.");
          const start = await startTaskLocked({ tx, now }, action);
          if (start.status !== "ok") conflict("Could not start the selected Task.");
          await setSessionFocus({ tx, now }, input, loaded.session, entry.planId, step.taskId);
          if (step.scopes?.length) {
            const declared = await declareScopes({ tx, now }, input, step.scopes);
            if (declared.status !== "ok")
              conflict(
                "message" in declared ? declared.message : "Cannot declare expected Scopes.",
              );
          }
          step.ready = false;
          step.waiting = "Claimed";
          step.status = start.task.status;
          step.claim = {
            sessionId,
            claimedAt: view.asOf,
            leaseExpiresAt: claim.task.leaseExpiresAt.toISOString(),
          };
          step.updatedAt = view.asOf;
        }
        return insertEvent(tx, {
          id: requestId,
          projectId,
          sessionId,
          actor: { ...principal, sessionId },
          now,
          type: "backlog.pickup",
          creationFingerprint: fingerprint,
          taskId: picked?.step.taskId,
          planId: picked?.entry.planId,
          payload: { revision: view.revision, recovery: picked?.step.recovery ?? null, noWork },
        });
      },
    );
    if (receipt.status === "not_found") return receipt;
    if (receipt.status === "conflict") conflict("Pickup ID already used for another request.");
    const replayed = receipt.status === "replay";
    const { noWork, recovery, revision } = receipt.row.payload as EventPayloads["backlog.pickup"];
    if (replayed && receipt.row.taskId) {
      const original = items.find((item) => item.step.taskId === receipt.row.taskId);
      const step = original?.step;
      if (
        !original ||
        !step ||
        step.claim?.sessionId !== sessionId ||
        step.claim.claimedAt !== receipt.row.createdAt.toISOString() ||
        step.status !== "in_progress" ||
        step.planStatus !== "active"
      ) {
        conflict(
          "The original pickup is no longer current. Inspect the backlog before using a new ID.",
        );
      }
      step.recovery = recovery;
      picked = await replayBrief(context, projectId, sessionId, items, original);
    }
    return {
      status: "ok" as const,
      data: {
        requestId,
        replayed,
        asOf: noWork ? receipt.row.createdAt.toISOString() : view.asOf,
        revision: noWork ? revision : view.revision,
        picked: picked ?? null,
        noWork,
      },
    };
  });
}
