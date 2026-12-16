"use client";

import { useEffect, useState } from "react";
import { Button } from "../../../../design-system/button";

const FEEDBACK_FOR_MS = 1500;

type CopyState = "idle" | "copied" | "failed";

const LABELS: Record<CopyState, string> = {
  idle: "Copy",
  copied: "Copied",
  failed: "Copy",
};

const FAILED_MESSAGE =
  "Couldn't copy. The command is selected; press Ctrl+C, or Command+C on a Mac, to copy it.";

function selectSource(sourceId: string) {
  const source = document.getElementById(sourceId);
  const selection = window.getSelection();
  if (!source || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(source);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function CopyButton({
  text,
  what,
  sourceId,
}: {
  text: string;
  what: string;
  sourceId: string;
}) {
  const [state, setState] = useState<CopyState>("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), FEEDBACK_FOR_MS);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("No clipboard.");
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      selectSource(sourceId);
      setState("failed");
    }
  }

  return (
    <>
      <Button variant="quiet" size="sm" className="lp-copy" onClick={copy}>
        {LABELS[state]}
        <span className="lp-sr-only"> {what}</span>
      </Button>
      <span
        className={state === "failed" ? "lp-copy-status" : "lp-sr-only"}
        role="status"
        aria-live="polite"
      >
        {state === "copied" ? `Copied the ${what}.` : null}
        {state === "failed" ? FAILED_MESSAGE : null}
      </span>
    </>
  );
}
