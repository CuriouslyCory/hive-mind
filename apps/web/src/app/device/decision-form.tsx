"use client";

import { type ReactNode, useActionState, useEffect, useRef } from "react";
import { Alert } from "../../design-system/alert";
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

function finalOutcome(result: DecisionResult | null): ReactNode {
  if (result?.kind === "approved") {
    return (
      <Alert tone="success">
        Approved. Return to your terminal; the CLI is now signed in as you.
      </Alert>
    );
  }
  if (result?.kind === "denied") {
    return <Alert>Denied. The CLI was not signed in. You can close this page.</Alert>;
  }
  if (
    result?.kind === "error" &&
    (result.reason === "expired" || result.reason === "already-decided")
  ) {
    return <Alert tone="danger">{FAILURE_MESSAGES[result.reason]}</Alert>;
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
      <div ref={outcomeRef} tabIndex={-1} className="dv-outcome">
        {outcome}
      </div>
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
