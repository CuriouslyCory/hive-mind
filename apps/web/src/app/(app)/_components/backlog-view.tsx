import Link from "next/link";
import { ProjectLivePage } from "../../../components/dashboard/project-live-updates";
import { Alert } from "../../../design-system/alert";
import { Badge } from "../../../design-system/badge";
import type { BacklogPage } from "../../../server/dashboard/board";
import { SafeMarkdown } from "../../../server/dashboard/markdown";
import { CopyBrief, EntryMoveControls, ResolveGateForm, ReviewControl } from "./backlog-controls";
import { formatUtc, TaskStatusText, Timestamp } from "./format";
import { planPath, sessionPath } from "./paths";
import { ProjectHeading } from "./project-heading";

type Backlog = BacklogPage["backlog"];
type Phase = Backlog["phases"][number];
type Entry = Phase["entries"][number];
type Step = Entry["steps"][number];

export const STALE_OBSERVATION_MS = 24 * 60 * 60 * 1000;

export function observationFreshness(checkedAt: Date, asOf: Date): "fresh" | "stale" {
  const age = asOf.getTime() - checkedAt.getTime();
  return age >= STALE_OBSERVATION_MS || age < 0 ? "stale" : "fresh";
}

function SessionRef({ data, sessionId }: { data: BacklogPage; sessionId: string }) {
  const label = data.sessions[sessionId];
  return (
    <Link href={sessionPath(data.project.id, sessionId)}>
      {label ? label.agent : `Session ${sessionId.slice(0, 8)}`}
    </Link>
  );
}

function ExternalState({ entry, asOf }: { entry: Entry; asOf: Date }) {
  if (!entry.source) return <Badge tone="neutral">Local</Badge>;
  const checkedAt = new Date(entry.source.checkedAt);
  const freshness = observationFreshness(checkedAt, asOf);
  return (
    <span className="external-state" data-testid="external-state" data-freshness={freshness}>
      <a href={entry.source.url} rel="noopener noreferrer nofollow">
        {entry.source.repository}#{entry.source.number}
      </a>{" "}
      <Badge tone={entry.source.state === "open" ? "success" : "info"}>
        {entry.source.state === "open" ? "Open" : "Closed"}
      </Badge>{" "}
      <span className={freshness === "stale" ? "stale-note" : "meta"}>
        {freshness === "stale" ? "Stale: checked " : "checked "}
        <Timestamp date={checkedAt} asOf={asOf} />
      </span>
    </span>
  );
}

function StepItem({ data, entry, step }: { data: BacklogPage; entry: Entry; step: Step }) {
  const ref = `${entry.key}/${step.key}`;
  const asOf = data.asOf;
  const projectId = data.project.id;
  const brief = data.briefs[ref] ?? "";
  return (
    <li className="step" data-testid="backlog-step" data-step={ref} data-ready={step.ready}>
      <div className="step-head">
        <code>{step.key}</code> <TaskStatusText status={step.status} />{" "}
        {step.ready ? (
          <Badge tone="honey">Ready</Badge>
        ) : (
          step.waiting && <span className="meta">Waiting: {step.waiting}</span>
        )}
        <CopyBrief text={brief} label={ref} />
      </div>
      <dl className="step-facts">
        {step.claim && (
          <>
            <dt>Holder</dt>
            <dd>
              <SessionRef data={data} sessionId={step.claim.sessionId} />{" "}
              <span className="meta">
                lease ends <Timestamp date={new Date(step.claim.leaseExpiresAt)} asOf={asOf} />
              </span>
            </dd>
          </>
        )}
        {step.recovery && (
          <>
            <dt>Previous holder</dt>
            <dd>
              <SessionRef data={data} sessionId={step.recovery.sessionId} />{" "}
              <span className="meta">
                stopped <Timestamp date={new Date(step.recovery.at)} asOf={asOf} />; check its
                handoff before resuming
              </span>
            </dd>
          </>
        )}
        {step.blockedReason && (
          <>
            <dt>Blocked</dt>
            <dd>{step.blockedReason}</dd>
          </>
        )}
        {step.requires && step.requires.length > 0 && (
          <>
            <dt>Requires</dt>
            <dd>
              {step.requires.map((required, index) => (
                <span key={required}>
                  {index > 0 && ", "}
                  <code>{required}</code>
                </span>
              ))}
            </dd>
          </>
        )}
        {step.gate && (
          <>
            <dt>Gate</dt>
            <dd data-testid="step-gate">
              {step.gate.kind === "decision" ? "Decision" : "Verification"}: {step.gate.reason}
              {step.resolution ? (
                <div className="meta" data-testid="gate-resolution">
                  Resolved by {data.resolvers[step.resolution.userId] ?? "a User"}{" "}
                  <time dateTime={step.resolution.at}>
                    {formatUtc(new Date(step.resolution.at))}
                  </time>{" "}
                  at backlog revision {step.resolution.revision}:{" "}
                  <a href={step.resolution.url} rel="noopener noreferrer nofollow">
                    evidence
                  </a>
                </div>
              ) : (
                <ResolveGateForm
                  projectId={projectId}
                  revision={data.backlog.revision}
                  entryKey={entry.key}
                  stepKey={step.key}
                  kind={step.gate.kind}
                />
              )}
            </dd>
          </>
        )}
        {step.evidence.length > 0 && (
          <>
            <dt>Evidence</dt>
            <dd>
              <ul>
                {step.evidence.map((url) => (
                  <li key={url}>
                    <a href={url} rel="noopener noreferrer nofollow">
                      {url}
                    </a>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {step.scopes && step.scopes.length > 0 && (
          <>
            <dt>Expected Scopes</dt>
            <dd>
              {step.scopes.map((pattern, index) => (
                <span key={pattern}>
                  {index > 0 && " "}
                  <code>{pattern}</code>
                </span>
              ))}
            </dd>
          </>
        )}
      </dl>
      <details>
        <summary>Brief and finish criteria</summary>
        <SafeMarkdown source={step.brief} />
        <h4>Finish when</h4>
        <SafeMarkdown source={step.finish} />
      </details>
    </li>
  );
}

function EntryCard({
  data,
  phase,
  entry,
  position,
}: {
  data: BacklogPage;
  phase: Phase;
  entry: Entry;
  position: number;
}) {
  const projectId = data.project.id;
  const done = entry.steps.filter((step) => step.status === "done").length;
  return (
    <li className="entry" data-testid="backlog-entry" data-entry={entry.key}>
      <div className="entry-head">
        <h3>
          {position}. {entry.title}
        </h3>
        <EntryMoveControls
          projectId={projectId}
          revision={data.backlog.revision}
          entryKey={entry.key}
          entryTitle={entry.title}
          phase={phase.key}
          position={position}
          count={phase.entries.length}
        />
      </div>
      <p className="meta">
        <code>{entry.key}</code> ·{" "}
        <Link href={planPath(projectId, entry.planKey)}>{entry.planKey}</Link> ·{" "}
        <ExternalState entry={entry} asOf={data.asOf} /> ·{" "}
        <span data-testid="entry-progress">
          {done} of {entry.steps.length} steps done
        </span>
      </p>
      <div className="entry-why">
        <SafeMarkdown source={entry.rationale} />
        {entry.github && <p className="meta">Priority: {entry.github.priority}</p>}
        {entry.github && entry.github.blockedBy.length > 0 && (
          <p className="meta">
            Blocked on GitHub by {entry.github.blockedBy.map((number) => `#${number}`).join(", ")}
            {entry.github.externalBlocker ? " and an issue in another repository" : ""}
          </p>
        )}
      </div>
      {entry.github?.review && (
        <ReviewControl
          projectId={projectId}
          revision={data.backlog.revision}
          entryKey={entry.key}
          review={entry.github.review}
        />
      )}
      <ol className="steps">
        {entry.steps.map((step) => (
          <StepItem key={step.key} data={data} entry={entry} step={step} />
        ))}
      </ol>
    </li>
  );
}

function RefreshStatus({ backlog, asOf }: { backlog: Backlog; asOf: Date }) {
  const sync = backlog.github;
  const refresh = backlog.refresh;
  if (!sync || !refresh) return null;
  return (
    <p className="meta" data-testid="github-refresh">
      GitHub refresh for {sync.repository}: {sync.enabled ? "on" : "off"}
      {sync.lastSuccess ? (
        <>
          {", last success "}
          <Timestamp date={new Date(sync.lastSuccess)} asOf={asOf} />
        </>
      ) : (
        ", never succeeded"
      )}
      {refresh.running && ", scan running"}
      {refresh.stale && ", stale"}
      {refresh.partial && ", partial"}
      {refresh.error && `, last error ${refresh.error}`}
    </p>
  );
}

export function BacklogView({ data }: { data: BacklogPage }) {
  const { project, asOf, backlog, recommendations } = data;
  const empty = backlog.phases.every((phase) => phase.entries.length === 0);
  return (
    <div data-testid="issues-backlog">
      <ProjectLivePage
        projectId={project.id}
        cursor={data.feedCursor}
        asOf={asOf}
        scope={{ kind: "project" }}
      />
      <ProjectHeading
        project={project}
        asOf={asOf}
        trail={[{ label: "Issues & backlog" }]}
        title="Issues & backlog"
      />
      <p className="project-lead">
        The shared queue in phase, entry and step order, at backlog revision{" "}
        <span data-testid="backlog-revision">{backlog.revision}</span>. GitHub state is an
        observation; only an explicit Task change finishes work. Copying a brief changes nothing.
      </p>
      <RefreshStatus backlog={backlog} asOf={asOf} />

      <section className="project-card" aria-labelledby="backlog-next" data-testid="backlog-next">
        <h2 id="backlog-next">Next independent options</h2>
        <p className="muted">
          Ranked like <code>hivemind backlog recommend</code>, without reserving anything. Start
          work only after <code>hivemind backlog pickup</code> succeeds.
        </p>
        {recommendations.recommendations.length === 0 ? (
          <p>
            {recommendations.noWork
              ? `${recommendations.noWork.reason} ${recommendations.noWork.nextCheck}`
              : "Nothing is ready."}
          </p>
        ) : (
          <ol>
            {recommendations.recommendations.map((pick) => (
              <li key={pick.ref} data-testid="recommendation">
                <code>{pick.ref}</code> {pick.entry.title}{" "}
                <Badge tone={pick.external === "stale" ? "honey" : "neutral"}>
                  {pick.external}
                </Badge>{" "}
                <CopyBrief text={data.briefs[pick.ref] ?? ""} label={pick.ref} />
                {pick.scope.overlap && (
                  <div className="intent">
                    Overlaps {pick.scope.overlap.against} ({pick.scope.overlap.source}{" "}
                    <code>{pick.scope.overlap.value}</code>)
                  </div>
                )}
                {pick.scope.gaps.length > 0 && (
                  <div className="intent">Independence unknown: {pick.scope.gaps.join("; ")}</div>
                )}
                {pick.handoff && (
                  <div className="intent">
                    Continues from a Session that intended: {pick.handoff.intent}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>

      {empty ? (
        <section className="project-card">
          <h2>Queue</h2>
          <p>
            The backlog is empty. Add entries with <code>hivemind backlog apply</code> or import a
            GitHub repository with <code>hivemind backlog github --import</code>.
          </p>
        </section>
      ) : (
        backlog.phases.map((phase) => (
          <section
            key={phase.key}
            className="project-card"
            aria-labelledby={`phase-${phase.key}`}
            data-testid="backlog-phase"
          >
            <h2 id={`phase-${phase.key}`}>{phase.title}</h2>
            {phase.entries.length === 0 ? (
              <p className="muted">No entries in this phase.</p>
            ) : (
              <ol className="entries">
                {phase.entries.map((entry, index) => (
                  <EntryCard
                    key={entry.key}
                    data={data}
                    phase={phase}
                    entry={entry}
                    position={index + 1}
                  />
                ))}
              </ol>
            )}
          </section>
        ))
      )}
      {backlog.refresh?.stale && (
        <Alert tone="warning" live={false} title="GitHub observations are stale">
          Run <code>hivemind backlog github --rescan</code> in the bound checkout.
        </Alert>
      )}
    </div>
  );
}
