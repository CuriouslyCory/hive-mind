import type { Route } from "next";
import Link from "next/link";
import type { ScratchpadLinkView, ScratchpadPageData } from "../../../server/dashboard/board";
import { SafeMarkdown } from "../../../server/dashboard/markdown";
import { AttributionText, Timestamp } from "./format";
import { NoteForm } from "./note-form";
import { Pager } from "./pager";
import { type CursorParams, planPath, sessionPath } from "./paths";
import { ScratchpadEditor } from "./scratchpad-editor";

export function ScratchpadLink({
  projectId,
  link,
}: {
  projectId: string;
  link: ScratchpadLinkView;
}) {
  if (link.kind === "url" && link.url) {
    return (
      <a href={link.url} rel="noopener noreferrer nofollow">
        {link.label}
      </a>
    );
  }
  if (link.kind === "session" && link.sessionId) {
    return <Link href={sessionPath(projectId, link.sessionId)}>{link.label}</Link>;
  }
  if (link.planKey) return <Link href={planPath(projectId, link.planKey)}>{link.label}</Link>;
  return <span>{link.label}</span>;
}

export function ScratchpadBodySection({
  data,
  label,
  heading,
  custom,
}: {
  data: ScratchpadPageData;
  label: string;
  heading: string;
  custom: boolean;
}) {
  const { scratchpad, project, asOf } = data;
  const archived = scratchpad.archivedAt !== null;
  return (
    <section className="project-card" aria-labelledby="pad-body" data-testid="pad-body">
      <h2 id="pad-body">{heading}</h2>
      <p className="meta" data-testid="pad-revision">
        Revision {scratchpad.revision}
        {scratchpad.updatedBy && scratchpad.updatedAt ? (
          <>
            {" · last changed by "}
            <AttributionText value={scratchpad.updatedBy} />{" "}
            <Timestamp date={scratchpad.updatedAt} asOf={asOf} />
            {scratchpad.updatedSessionId && (
              <>
                {" in "}
                <Link href={sessionPath(project.id, scratchpad.updatedSessionId)}>a Session</Link>
              </>
            )}
          </>
        ) : (
          " · nothing written yet"
        )}
        {scratchpad.createdBy && scratchpad.createdAt && (
          <>
            {" · created by "}
            <AttributionText value={scratchpad.createdBy} />{" "}
            <Timestamp date={scratchpad.createdAt} asOf={asOf} />
          </>
        )}
      </p>
      {scratchpad.body === "" ? (
        <p className="muted">Empty.</p>
      ) : (
        <SafeMarkdown source={scratchpad.body} />
      )}
      {scratchpad.links.length > 0 && (
        <>
          <h3>Links</h3>
          <ul>
            {scratchpad.links.map((link) => (
              <li key={`${link.kind}:${link.label}`}>
                <ScratchpadLink projectId={project.id} link={link} />
              </li>
            ))}
          </ul>
        </>
      )}
      {archived ? (
        <p className="muted">Archived: its body, notes and history stay readable.</p>
      ) : (
        <ScratchpadEditor
          key={scratchpad.id}
          projectId={project.id}
          padRef={scratchpad.id}
          custom={custom}
          label={label}
          current={{
            revision: scratchpad.revision,
            title: scratchpad.title,
            purpose: scratchpad.purpose,
            body: scratchpad.body,
          }}
        />
      )}
    </section>
  );
}

export function ScratchpadNotesSection({
  data,
  path,
  cursors,
}: {
  data: ScratchpadPageData;
  path: Route;
  cursors: CursorParams;
}) {
  const { scratchpad, project, asOf, notes } = data;
  return (
    <section className="project-card" aria-labelledby="pad-notes" data-testid="pad-notes">
      <h2 id="pad-notes">Notes</h2>
      {scratchpad.archivedAt === null && <NoteForm projectId={project.id} padRef={scratchpad.id} />}
      {notes.items.length === 0 ? (
        <p className="muted">No notes yet.</p>
      ) : (
        <ol className="events" aria-label="Notes, newest first">
          {notes.items.map((note) => (
            <li key={note.id} data-testid="pad-note">
              <SafeMarkdown source={note.text} />
              {note.links.length > 0 && (
                <p className="meta">
                  {note.links.map((link, index) => (
                    <span key={`${link.kind}:${link.label}`}>
                      {index > 0 && ", "}
                      <ScratchpadLink projectId={project.id} link={link} />
                    </span>
                  ))}
                </p>
              )}
              <p className="meta">
                <AttributionText value={note.actor} />{" "}
                <Timestamp date={note.createdAt} asOf={asOf} />
                {note.actorSessionId && (
                  <>
                    {" · "}
                    <Link href={sessionPath(project.id, note.actorSessionId)}>Session</Link>
                  </>
                )}
              </p>
            </li>
          ))}
        </ol>
      )}
      <Pager
        path={path}
        current={cursors}
        param="notes"
        nextCursor={notes.nextCursor}
        label="notes"
      />
    </section>
  );
}

export function ScratchpadHistorySection({
  data,
  path,
  cursors,
}: {
  data: ScratchpadPageData;
  path: Route;
  cursors: CursorParams;
}) {
  const { revisions, asOf } = data;
  return (
    <section className="project-card" aria-labelledby="pad-history" data-testid="pad-history">
      <h2 id="pad-history">History</h2>
      {revisions.items.length === 0 ? (
        <p className="muted">No revisions yet.</p>
      ) : (
        <ol className="events" aria-label="Revisions, newest first">
          {revisions.items.map((revision) => (
            <li key={revision.revision}>
              <details>
                <summary>
                  Revision {revision.revision} ({revision.change}) by{" "}
                  <AttributionText value={revision.actor} />{" "}
                  <Timestamp date={revision.createdAt} asOf={asOf} />
                </summary>
                <p className="meta">Title: {revision.title}</p>
                {revision.purpose && <p className="meta">Purpose: {revision.purpose}</p>}
                <pre className="board-pre">{revision.body || "(empty)"}</pre>
              </details>
            </li>
          ))}
        </ol>
      )}
      <Pager
        path={path}
        current={cursors}
        param="revisions"
        nextCursor={revisions.nextCursor}
        label="revisions"
      />
    </section>
  );
}
