"use client";

import { type FormEvent, useEffect, useId, useState, useTransition } from "react";
import { Alert } from "../../../design-system/alert";
import { Button } from "../../../design-system/button";
import { Input } from "../../../design-system/input";
import type { BacklogActionResult } from "../../../server/dashboard/board-actions";
import { changeBacklogAction } from "../projects/[projectId]/actions";

type Change =
  | { op: "move"; key: string; phase: string; position: number }
  | { op: "githubReviewed"; key: string }
  | { op: "resolve"; key: string; stepKey: string; url: string };

function useBacklogChange(projectId: string, revision: number) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ tone: "danger" | "warning"; text: string } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  function run(change: Change, done: string, onOk?: () => void) {
    setMessage(null);
    setStatus(null);
    startTransition(async () => {
      const result: BacklogActionResult = await changeBacklogAction({
        projectId,
        expectedRevision: revision,
        change,
      });
      if (result.ok) {
        setStatus(result.changed ? done : "Nothing changed.");
        onOk?.();
        return;
      }
      setMessage({ tone: result.kind === "conflict" ? "warning" : "danger", text: result.message });
    });
  }
  return { pending, message, status, run };
}

function Feedback({
  message,
  status,
}: {
  message: { tone: "danger" | "warning"; text: string } | null;
  status: string | null;
}) {
  return (
    <>
      {message && (
        <Alert tone={message.tone} title="Not saved">
          {message.text}
        </Alert>
      )}
      <span className="hm-sr-only" role="status" aria-live="polite">
        {status}
      </span>
    </>
  );
}

export function EntryMoveControls({
  projectId,
  revision,
  entryKey,
  entryTitle,
  phase,
  position,
  count,
}: {
  projectId: string;
  revision: number;
  entryKey: string;
  entryTitle: string;
  phase: string;
  position: number;
  count: number;
}) {
  const { pending, message, status, run } = useBacklogChange(projectId, revision);
  if (count < 2) return null;
  return (
    <div className="board-actions" data-testid="entry-move">
      <Button
        size="sm"
        variant="quiet"
        disabled={pending || position === 1}
        aria-label={`Move ${entryTitle} up`}
        onClick={() =>
          run(
            { op: "move", key: entryKey, phase, position: position - 1 },
            `Moved ${entryTitle} up.`,
          )
        }
      >
        Move up
      </Button>
      <Button
        size="sm"
        variant="quiet"
        disabled={pending || position === count}
        aria-label={`Move ${entryTitle} down`}
        onClick={() =>
          run(
            { op: "move", key: entryKey, phase, position: position + 1 },
            `Moved ${entryTitle} down.`,
          )
        }
      >
        Move down
      </Button>
      <Feedback message={message} status={status} />
    </div>
  );
}

export function ReviewControl({
  projectId,
  revision,
  entryKey,
  review,
}: {
  projectId: string;
  revision: number;
  entryKey: string;
  review: "match" | "scope";
}) {
  const { pending, message, status, run } = useBacklogChange(projectId, revision);
  return (
    <div className="board-review" data-testid="entry-review">
      <Alert tone="warning" live={false} title="Needs review">
        {review === "match"
          ? "Check that this entry tracks the right GitHub issue."
          : "The issue's title or body changed. Compare it with the linked Plan and its steps."}{" "}
        Acknowledging grants no approval. Open blockers and pending reviews prevent new claims.
      </Alert>
      <Button
        size="sm"
        disabled={pending}
        onClick={() => run({ op: "githubReviewed", key: entryKey }, "Review recorded.")}
      >
        Mark reviewed
      </Button>
      <Feedback message={message} status={status} />
    </div>
  );
}

export function ResolveGateForm({
  projectId,
  revision,
  entryKey,
  stepKey,
  kind,
}: {
  projectId: string;
  revision: number;
  entryKey: string;
  stepKey: string;
  kind: "decision" | "verification";
}) {
  const [url, setUrl] = useState("");
  const { pending, message, status, run } = useBacklogChange(projectId, revision);
  const verb = kind === "decision" ? "Record decision" : "Confirm verification";
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run({ op: "resolve", key: entryKey, stepKey, url }, `${verb} saved.`, () => setUrl(""));
  }
  return (
    <form
      className="board-form board-inline"
      onSubmit={onSubmit}
      aria-label={`${verb} for ${entryKey}/${stepKey}`}
    >
      <Input
        label="Evidence link"
        type="url"
        required
        placeholder="https://github.com/org/repo/issues/42#issuecomment-1"
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        help="Recorded under your name with the backlog revision and time. The link's contents grant nothing by themselves."
      />
      <Button type="submit" size="sm" variant="honey" disabled={pending || url === ""}>
        {verb}
      </Button>
      <Feedback message={message} status={status} />
    </form>
  );
}

export function CopyBrief({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const id = useId();
  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("No clipboard.");
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <span className="copy-brief">
      <Button size="sm" variant="quiet" onClick={copy} aria-describedby={id}>
        {state === "copied" ? "Copied" : "Copy brief"}
        <span className="hm-sr-only"> for {label}</span>
      </Button>
      <span
        id={id}
        role="status"
        aria-live="polite"
        className={state === "failed" ? "meta" : "hm-sr-only"}
      >
        {state === "copied" ? `Copied the brief for ${label}.` : null}
        {state === "failed" ? "Couldn't copy. Open the brief below and select it." : null}
      </span>
    </span>
  );
}
