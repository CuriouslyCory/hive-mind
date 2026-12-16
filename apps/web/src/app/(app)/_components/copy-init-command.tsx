"use client";

import { useEffect, useState } from "react";
import { Button } from "../../../design-system/button";

export function CopyInitCommand({ projectId }: { projectId: string }) {
  const command = `hivemind init --project ${projectId}`;
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <>
      <Button
        variant="quiet"
        size="sm"
        icon={state === "copied" ? "check" : "link"}
        title="Run this command in another repository to link it to this Project"
        onClick={copy}
      >
        {state === "copied" ? "Copied" : "Copy init command"}
      </Button>
      <span role="status" className={state === "failed" ? undefined : "hm-sr-only"}>
        {state === "copied" && "Copied the init command."}
        {state === "failed" && (
          <>
            Couldn’t copy. Run <code className="hm-code">{command}</code> in the other repository.
          </>
        )}
      </span>
    </>
  );
}
