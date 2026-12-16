"use client";

import { useActionState, useEffect, useRef } from "react";
import { Alert, type AlertTone } from "../../design-system/alert";
import { Button } from "../../design-system/button";
import type { DecisionFailure, DecisionResult } from "../../server/device-approval";
import { decideDeviceAuthorization } from "./actions";

const FAILURE_MESSAGES: Record<DecisionFailure, string> = {
  "cross-origin": "This request did not come from this site, so nothing was changed.",
  "signed-out": "You are signed out. Sign in again, then reopen the link from your terminal.",
  invalid: "That code was not found. Check the code shown in your terminal.",
  expired: "This code has expired. Run `hivemind login` again to get a new one.",
  "already-decided": "This request was already approved or denied.",
  "not-reviewed": "Reload this page to review the request, then decide.",
  "other-user": "This code cannot be approved from this account.",
};

function finalOutcome(result: DecisionResult | null): { tone: AlertTone; message: string } | null {
  if (result?.kind === "approved") {
    return {
      tone: "success",
      message: "Approved. Return to your terminal; the CLI is now signed in as you.",
    };
  }
  if (result?.kind === "denied") {
    return { tone: "info", message: "Denied. The CLI was not signed in. You can close this page." };
  }
  if (
    result?.kind === "error" &&
    (result.reason === "expired" || result.reason === "already-decided")
  ) {
    return { tone: "danger", message: FAILURE_MESSAGES[result.reason] };
  }
  return null;
}

export function DecisionForm({ userCode }: { userCode: string }) {
  const [result, decide, pending] = useActionState(decideDeviceAuthorization, null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const outcome = finalOutcome(result);
  const hasOutcome = outcome !== null;

  useEffect(() => {
    if (hasOutcome) outcomeRef.current?.focus();
  }, [hasOutcome]);

  if (hasOutcome) {
    return (
      <Alert ref={outcomeRef} tabIndex={-1} className="dv-outcome" tone={outcome.tone}>
        {outcome.message}
      </Alert>
    );
  }

  return (
    <>
      {result?.kind === "error" && <Alert tone="danger">{FAILURE_MESSAGES[result.reason]}</Alert>}
      <form
        className="dv-decision"
        action={decide}
        aria-busy={pending || undefined}
        onSubmit={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <input type="hidden" name="user_code" value={userCode} />
        <Button
          type="submit"
          variant="primary"
          name="decision"
          value="approve"
          aria-disabled={pending || undefined}
        >
          Approve
        </Button>
        <Button type="submit" name="decision" value="deny" aria-disabled={pending || undefined}>
          Deny
        </Button>
      </form>
    </>
  );
}
