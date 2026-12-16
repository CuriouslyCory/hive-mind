import Link from "next/link";
import { ProjectLivePage } from "../../../components/dashboard/project-live-updates";
import { Alert } from "../../../design-system/alert";
import { Badge, type BadgeTone } from "../../../design-system/badge";
import type {
  ActiveThreadsPage,
  IssueRef,
  ThreadState,
  ThreadView,
} from "../../../server/dashboard/board";
import { SafeMarkdown } from "../../../server/dashboard/markdown";
import { AttributionText, Optional, SessionStatusText, TaskStatusText, Timestamp } from "./format";
import { SessionFocus } from "./lists";
import { backlogPath, planPath, sessionPath } from "./paths";
import { ProjectHeading } from "./project-heading";
import { OverlapText } from "./project-overview";

const STATE_LABEL: Record<ThreadState, { label: string; tone: BadgeTone }> = {
  live: { label: "Live", tone: "success" },
  idle: { label: "Idle", tone: "neutral" },
  stale: { label: "Stale", tone: "honey" },
  terminal: { label: "Ended", tone: "info" },
};

function IssueList({ projectId, issues }: { projectId: string; issues: IssueRef[] }) {
  if (issues.length === 0) return <span className="muted">none</span>;
  return (
    <>
      {issues.map((issue, index) => (
        <span key={issue.ref}>
          {index > 0 && ", "}
          {issue.source ? (
            <a href={issue.source.url} rel="noopener noreferrer nofollow">
              {issue.source.repository}#{issue.source.number}
            </a>
          ) : (
            <Link href={backlogPath(projectId)}>{issue.entryTitle}</Link>
          )}{" "}
          <code>{issue.ref}</code>
          {issue.source?.state === "closed" && " (closed)"}
        </span>
      ))}
    </>
  );
}

function ThreadCard({
  projectId,
  thread,
  asOf,
}: {
  projectId: string;
  thread: ThreadView;
  asOf: Date;
}) {
  const state = STATE_LABEL[thread.state];
  return (
    <li
      className="thread"
      data-testid="thread"
      data-session-id={thread.id}
      data-thread-state={thread.state}
    >
      <div className="thread-head">
        <h3>
          <Link href={sessionPath(projectId, thread.id)}>{thread.agent}</Link>
        </h3>
        <Badge tone={state.tone}>
          <span className="hm-sr-only">Freshness: </span>
          {state.label}
        </Badge>
        <SessionStatusText status={thread.status} />
      </div>
      <p className="thread-intent">{thread.intent}</p>
      <dl className="thread-facts">
        <dt>Owner</dt>
        <dd>
          <AttributionText value={thread.owner} />
        </dd>
        <dt>Branch</dt>
        <dd>
          <Optional value={thread.gitBranch} />
          {thread.machine && <span className="muted"> on {thread.machine}</span>}
        </dd>
        <dt>Issue</dt>
        <dd>
          <IssueList projectId={projectId} issues={thread.issues} />
        </dd>
        <dt>Focus</dt>
        <dd>
          <SessionFocus projectId={projectId} session={thread} />
        </dd>
        <dt>Claims</dt>
        <dd>
          {thread.claims.items.length === 0 ? (
            <span className="muted">none</span>
          ) : (
            <ul>
              {thread.claims.items.map((claim) => (
                <li key={claim.task.id}>
                  <Link href={planPath(projectId, claim.task.planKey)}>
                    {claim.task.planKey} Task {claim.task.position}: {claim.task.title}
                  </Link>{" "}
                  <TaskStatusText status={claim.task.status} />{" "}
                  <span className="meta">
                    {claim.usable ? "lease ends " : "lapsed "}
                    <Timestamp date={claim.leaseExpiresAt} asOf={asOf} />
                  </span>
                </li>
              ))}
              {!thread.claims.complete && <li className="muted">and more</li>}
            </ul>
          )}
        </dd>
        <dt>Heartbeat</dt>
        <dd>
          <Timestamp date={thread.lastHeartbeatAt} asOf={asOf} />
          <span className="muted">
            {" "}
            · started <Timestamp date={thread.startedAt} asOf={asOf} />
          </span>
        </dd>
        <dt>Scope</dt>
        <dd>
          {thread.declaredScopes.length === 0 ? (
            <span className="muted">none declared</span>
          ) : (
            thread.declaredScopes.map((scope, index) => (
              <span key={scope.id}>
                {index > 0 && " "}
                <code>{scope.value}</code>
              </span>
            ))
          )}
          <span className="muted">
            {" "}
            · {thread.touchedScopeCount} touched path{thread.touchedScopeCount === 1 ? "" : "s"}
            {thread.scopeComplete ? "" : " (incomplete)"}
          </span>
        </dd>
        <dt>Overlaps</dt>
        <dd>
          {thread.overlapCount === 0 ? (
            <span className="muted">
              {thread.overlapCountComplete ? "none" : "unknown; the overlap list is incomplete"}
            </span>
          ) : (
            <a href="#thread-overlaps">
              {thread.overlapCountComplete ? "" : "at least "}
              {thread.overlapCount} overlap{thread.overlapCount === 1 ? "" : "s"}
            </a>
          )}
        </dd>
      </dl>
    </li>
  );
}

export function ThreadsView({ data }: { data: ActiveThreadsPage }) {
  const { project, asOf } = data;
  const live = data.threads.items.filter((thread) => thread.state !== "stale");
  const stale = data.threads.items.filter((thread) => thread.state === "stale");
  return (
    <div data-testid="active-threads">
      <ProjectLivePage
        projectId={project.id}
        cursor={data.feedCursor}
        asOf={asOf}
        scope={{ kind: "project" }}
      />
      <ProjectHeading
        project={project}
        asOf={asOf}
        trail={[{ label: "Active threads" }]}
        title="Active threads"
      />
      <p className="project-lead">
        Who is working on what, as of the time above. A Session is stale 5 minutes after its last
        heartbeat and abandoned after 30; the page rechecks every minute even when nothing else
        changes.
      </p>

      <section className="project-card" aria-labelledby="threads-live">
        <h2 id="threads-live">Live and idle</h2>
        {live.length === 0 ? (
          <p>No live Sessions.</p>
        ) : (
          <ul className="threads">
            {live.map((thread) => (
              <ThreadCard key={thread.id} projectId={project.id} thread={thread} asOf={asOf} />
            ))}
          </ul>
        )}
        {!data.threads.complete && (
          <Alert tone="info" live={false} title="Showing the 20 most recent">
            More Sessions are live or stale than this view lists.
          </Alert>
        )}
      </section>

      <section className="project-card" aria-labelledby="threads-stale">
        <h2 id="threads-stale">Stale</h2>
        <p className="muted">
          No heartbeat for 5 minutes. Their claims have lapsed or will; they can still resume by
          heartbeating.
        </p>
        {stale.length === 0 ? (
          <p>No stale Sessions.</p>
        ) : (
          <ul className="threads">
            {stale.map((thread) => (
              <ThreadCard key={thread.id} projectId={project.id} thread={thread} asOf={asOf} />
            ))}
          </ul>
        )}
      </section>

      <section className="project-card" aria-labelledby="thread-overlaps">
        <h2 id="thread-overlaps">Overlaps</h2>
        <p className="muted">Advisory: overlapping Scopes never block work.</p>
        {data.overlaps.items.length === 0 ? (
          <p>{data.overlaps.complete ? "No overlaps." : "No overlaps found so far."}</p>
        ) : (
          <ul>
            {data.overlaps.items.map((overlap) => (
              <li
                key={`${overlap.sessionId}|${overlap.scope}|${overlap.otherSessionId}|${overlap.otherScope}`}
              >
                <OverlapText projectId={project.id} overlap={overlap} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="project-card" aria-labelledby="threads-handoffs">
        <h2 id="threads-handoffs">Latest handoffs</h2>
        <p className="muted">Sessions that ended or were abandoned, most recent first.</p>
        {data.handoffs.items.length === 0 ? (
          <p>No handoffs yet.</p>
        ) : (
          <ol className="events">
            {data.handoffs.items.map((handoff) => (
              <li key={handoff.id} data-testid="handoff">
                <p>
                  <Link href={sessionPath(project.id, handoff.id)}>{handoff.agent}</Link>{" "}
                  <SessionStatusText status={handoff.status} />{" "}
                  <span className="muted">{handoff.intent}</span>
                </p>
                {handoff.summary ? (
                  <SafeMarkdown source={handoff.summary} />
                ) : (
                  <p className="muted">No end summary.</p>
                )}
                <p className="meta">
                  {handoff.issues.length > 0 && (
                    <>
                      <IssueList projectId={project.id} issues={handoff.issues} />
                      {" · "}
                    </>
                  )}
                  <AttributionText value={handoff.owner} />
                  {" · "}
                  <Timestamp date={handoff.endedAt ?? handoff.lastHeartbeatAt} asOf={asOf} />
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
