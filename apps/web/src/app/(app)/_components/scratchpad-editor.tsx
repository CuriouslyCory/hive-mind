"use client";

import { MAX_SCRATCHPAD_BODY_BYTES, utf8ByteLength } from "@hivemind/contract";
import { type FormEvent, useId, useState, useTransition } from "react";
import { Alert } from "../../../design-system/alert";
import { Button } from "../../../design-system/button";
import { Input } from "../../../design-system/input";
import type { ScratchpadContent } from "../../../server/dashboard/board-actions";
import { saveScratchpadAction } from "../projects/[projectId]/actions";
import { settleAction } from "./settle-action";

export interface EditableScratchpad {
  revision: number;
  title: string;
  purpose: string | null;
  body: string;
}

interface Draft {
  title: string;
  purpose: string;
  body: string;
}

type EditorState =
  | { mode: "view" }
  | {
      mode: "edit";
      base: number;
      draft: Draft;
      conflict: ScratchpadContent | null;
      error: string | null;
    };

function draftOf(content: EditableScratchpad): Draft {
  return { title: content.title, purpose: content.purpose ?? "", body: content.body };
}

export function ScratchpadEditor({
  projectId,
  padRef,
  current,
  custom,
  label,
}: {
  projectId: string;
  padRef: string;
  current: EditableScratchpad;
  custom: boolean;
  label: string;
}) {
  const [state, setState] = useState<EditorState>({ mode: "view" });
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const formId = useId();

  if (state.mode === "view") {
    return (
      <div className="board-editor">
        <Button
          size="sm"
          onClick={() => {
            setSaved(null);
            setState({
              mode: "edit",
              base: current.revision,
              draft: draftOf(current),
              conflict: null,
              error: null,
            });
          }}
        >
          Edit {label}
        </Button>
        <span className="hm-sr-only" role="status" aria-live="polite">
          {saved}
        </span>
      </div>
    );
  }

  const editing = state;
  const bodyBytes = utf8ByteLength(editing.draft.body);
  const tooLong = bodyBytes > MAX_SCRATCHPAD_BODY_BYTES;
  const movedOn = editing.conflict === null && current.revision !== editing.base;

  function update(patch: Partial<Draft>) {
    setState({ ...editing, draft: { ...editing.draft, ...patch } });
  }

  function save(base: number) {
    const draft = editing.draft;
    startTransition(async () => {
      const result = await settleAction(() =>
        saveScratchpadAction({
          projectId,
          padRef,
          expectedRevision: base,
          ...(custom ? { title: draft.title, purpose: draft.purpose.trim() || null } : {}),
          body: draft.body.length > 0 ? draft.body : null,
        }),
      );
      if (result.ok) {
        setSaved(
          result.changed ? `Saved revision ${result.revision}.` : "Nothing changed; not saved.",
        );
        setState({ mode: "view" });
        return;
      }
      if (result.kind === "conflict") {
        setState({ ...editing, base, conflict: result.current, error: result.message });
        return;
      }
      setState({ ...editing, base, error: result.message });
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing.conflict !== null || tooLong) return;
    save(editing.base);
  }

  return (
    <form className="board-editor board-form" onSubmit={onSubmit} aria-label={`Edit ${label}`}>
      {movedOn && (
        <Alert tone="warning" title={`Revision ${current.revision} arrived while you edit.`}>
          Your draft is based on revision {editing.base} and is kept. Saving will show both versions
          so you can choose.
        </Alert>
      )}
      {editing.conflict && (
        <div data-testid="edit-conflict">
          <Alert tone="warning" title="Your edit conflicts with a newer revision.">
            {editing.error}
          </Alert>
          <details open className="board-compare">
            <summary>Revision {editing.conflict.revision} as saved</summary>
            <pre className="board-pre">{editing.conflict.body || "(empty)"}</pre>
          </details>
          <div className="board-actions">
            <Button
              size="sm"
              variant="honey"
              disabled={pending || tooLong}
              onClick={() => {
                const conflict = editing.conflict;
                if (conflict) save(conflict.revision);
              }}
            >
              Save my draft over revision {editing.conflict.revision}
            </Button>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => {
                const conflict = editing.conflict;
                if (!conflict) return;
                setState({
                  mode: "edit",
                  base: conflict.revision,
                  draft: draftOf(conflict),
                  conflict: null,
                  error: null,
                });
              }}
            >
              Discard my draft and edit revision {editing.conflict.revision}
            </Button>
          </div>
        </div>
      )}
      {editing.error && editing.conflict === null && (
        <Alert tone="danger" title="Not saved">
          {editing.error}
        </Alert>
      )}
      {custom && (
        <>
          <Input
            label="Title"
            value={editing.draft.title}
            maxLength={120}
            required
            readOnly={pending}
            onChange={(event) => update({ title: event.target.value })}
          />
          <Input
            label="Purpose"
            value={editing.draft.purpose}
            maxLength={280}
            readOnly={pending}
            onChange={(event) => update({ purpose: event.target.value })}
          />
        </>
      )}
      <div className="hm-field">
        <label className="hm-label" htmlFor={`${formId}-body`}>
          Body (markdown)
        </label>
        <textarea
          id={`${formId}-body`}
          className="hm-input board-textarea"
          value={editing.draft.body}
          rows={14}
          readOnly={pending}
          aria-invalid={tooLong || undefined}
          aria-describedby={`${formId}-body-help`}
          onChange={(event) => update({ body: event.target.value })}
        />
        <div className="hm-help" id={`${formId}-body-help`}>
          {bodyBytes.toLocaleString("en-US")} of {MAX_SCRATCHPAD_BODY_BYTES.toLocaleString("en-US")}{" "}
          bytes. Editing revision {editing.base}.
        </div>
      </div>
      <div className="board-actions">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={pending || tooLong || editing.conflict !== null}
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        <Button
          size="sm"
          variant="quiet"
          disabled={pending}
          onClick={() => setState({ mode: "view" })}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
