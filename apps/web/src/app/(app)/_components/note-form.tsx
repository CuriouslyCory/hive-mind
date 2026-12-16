"use client";

import { MAX_SCRATCHPAD_NOTE_BYTES, utf8ByteLength } from "@hivemind/contract";
import { type FormEvent, useId, useState, useTransition } from "react";
import { Alert } from "../../../design-system/alert";
import { Button } from "../../../design-system/button";
import { appendNoteAction } from "../projects/[projectId]/actions";
import { settleAction } from "./settle-action";

export function NoteForm({ projectId, padRef }: { projectId: string; padRef: string }) {
  const [text, setText] = useState("");
  const [noteId, setNoteId] = useState(() => crypto.randomUUID());
  const [sentText, setSentText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const id = useId();
  const bytes = utf8ByteLength(text);
  const tooLong = bytes > MAX_SCRATCHPAD_NOTE_BYTES;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (text.trim() === "" || tooLong) return;
    setSentText(text);
    startTransition(async () => {
      const result = await settleAction(() =>
        appendNoteAction({ projectId, padRef, noteId, text }),
      );
      if (result.ok) {
        setText("");
        setNoteId(crypto.randomUUID());
        setSentText(null);
        setError(null);
        setStatus("Note added.");
        return;
      }
      setStatus(null);
      setError(result.message);
    });
  }

  return (
    <form className="board-form" onSubmit={onSubmit} aria-label="Add a note">
      {error && (
        <Alert tone="danger" title="Note not added">
          {error} Your text is kept. Sending the same text again stores it once; edited text is sent
          as a new note.
        </Alert>
      )}
      <div className="hm-field">
        <label className="hm-label" htmlFor={`${id}-note`}>
          Add a note (markdown)
        </label>
        <textarea
          id={`${id}-note`}
          className="hm-input board-textarea"
          rows={4}
          readOnly={pending}
          value={text}
          aria-invalid={tooLong || undefined}
          aria-describedby={`${id}-note-help`}
          onChange={(event) => {
            const next = event.target.value;
            if (sentText !== null && next !== sentText) {
              setNoteId(crypto.randomUUID());
              setSentText(null);
            }
            setText(next);
            setStatus(null);
          }}
        />
        <div className="hm-help" id={`${id}-note-help`}>
          Notes are appended and never edited. {bytes.toLocaleString("en-US")} of{" "}
          {MAX_SCRATCHPAD_NOTE_BYTES.toLocaleString("en-US")} bytes.
        </div>
      </div>
      <div className="board-actions">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={pending || tooLong || text.trim() === ""}
        >
          {pending ? "Adding…" : "Add note"}
        </Button>
        <span className="hm-sr-only" role="status" aria-live="polite">
          {status}
        </span>
      </div>
    </form>
  );
}
