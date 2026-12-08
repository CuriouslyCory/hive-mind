"use client";

import type { BacklogStepView, TrackerCommandInput, TrackerCommandName } from "@hivemind/tracker";
import { useRouter } from "next/navigation";
import { createContext, useContext, useRef, useState } from "react";
import { runTrackerAction } from "../actions";

export interface TrackerStatus {
  kind: "working" | "done" | "error";
  text: string;
}

export interface TrackerRunner {
  run<N extends TrackerCommandName>(
    command: N,
    input: TrackerCommandInput<N>,
    success: string,
  ): Promise<boolean>;
  copy(text: string, success: string): Promise<boolean>;
  copyPrompt(step: BacklogStepView): Promise<boolean>;
  setStepComplete(step: BacklogStepView, complete: boolean): Promise<boolean>;
}

const TrackerContext = createContext<TrackerRunner | null>(null);

export const TrackerProvider = TrackerContext.Provider;

export function useTracker(): TrackerRunner {
  const runner = useContext(TrackerContext);
  if (!runner) throw new Error("useTracker must be used inside TrackerProvider.");
  return runner;
}

async function copyText(content: string): Promise<void> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(content);
      return;
    } catch {}
  }
  const previous = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = content;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (previous instanceof HTMLElement) previous.focus();
  if (!copied) throw new Error("The browser refused to copy.");
}

export function useTrackerRunner(): [TrackerRunner, TrackerStatus | null] {
  const router = useRouter();
  const [status, setStatusText] = useState<TrackerStatus | null>(null);
  const shown = useRef<TrackerStatus | null>(null);

  function setStatus(next: TrackerStatus) {
    const repeated = shown.current?.text === next.text;
    shown.current = next;
    if (!repeated) {
      setStatusText(next);
      return;
    }
    setStatusText(null);
    setTimeout(() => {
      if (shown.current === next) setStatusText(next);
    }, 100);
  }

  async function run<N extends TrackerCommandName>(
    command: N,
    input: TrackerCommandInput<N>,
    success: string,
  ): Promise<boolean> {
    setStatus({ kind: "working", text: "Saving…" });
    try {
      const outcome = await runTrackerAction(command, input);
      if (!outcome?.ok) {
        setStatus({ kind: "error", text: outcome?.error ?? "The change was not saved." });
        return false;
      }
    } catch {
      setStatus({ kind: "error", text: "Could not reach the server. Try again." });
      return false;
    }
    setStatus({ kind: "done", text: success });
    router.refresh();
    return true;
  }

  async function copy(text: string, success: string): Promise<boolean> {
    try {
      await copyText(text);
    } catch {
      setStatus({ kind: "error", text: "Could not copy to the clipboard." });
      return false;
    }
    setStatus({ kind: "done", text: success });
    return true;
  }

  async function copyPrompt(step: BacklogStepView): Promise<boolean> {
    if (step.prompt === null) return false;
    if (!(await copy(step.prompt, `Copied the prompt for ${step.label}.`))) return false;
    if (step.completedAt !== null) return true;
    return run(
      "set-step-complete",
      { id: step.id, complete: true },
      `Copied the prompt for ${step.label} and marked the step complete.`,
    );
  }

  function setStepComplete(step: BacklogStepView, complete: boolean): Promise<boolean> {
    return run(
      "set-step-complete",
      { id: step.id, complete },
      complete ? `Marked ${step.label} complete.` : `Marked ${step.label} not complete.`,
    );
  }

  return [{ run, copy, copyPrompt, setStepComplete }, status];
}
