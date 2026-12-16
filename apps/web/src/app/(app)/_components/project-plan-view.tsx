import type { Route } from "next";
import Link from "next/link";
import { ProjectLivePage } from "../../../components/dashboard/project-live-updates";
import { Alert } from "../../../design-system/alert";
import type { ProjectPlanPage } from "../../../server/dashboard/board";
import { AttributionText, PlanStatusText, ProgressText, Timestamp } from "./format";
import { backlogPath, type CursorParams, planPath } from "./paths";
import { ProjectHeading } from "./project-heading";
import {
  ScratchpadBodySection,
  ScratchpadHistorySection,
  ScratchpadNotesSection,
} from "./scratchpad-sections";
import { TableScroll } from "./table-scroll";

function Incomplete({ what }: { what: string }) {
  return (
    <Alert tone="info" live={false} title="Showing the first ones">
      More {what} exist than this view lists.
    </Alert>
  );
}

export function ProjectPlanView({
  data,
  path,
  cursors,
}: {
  data: ProjectPlanPage;
  path: Route;
  cursors: CursorParams;
}) {
  const { project, asOf } = data;
  return (
    <div data-testid="project-plan">
      <ProjectLivePage
        projectId={project.id}
        cursor={data.feedCursor}
        asOf={asOf}
        scope={{ kind: "project" }}
      />
      <ProjectHeading
        project={project}
        asOf={asOf}
        trail={[{ label: "Project plan" }]}
        title="Project plan"
      />
      <p className="project-lead">
        The team's overview of goals and priorities. Progress, blockers, decisions and dependencies
        below it are read live from Plans, Tasks and the backlog; they are never stored in the
        overview.
      </p>

      <ScratchpadBodySection data={data} label="overview" heading="Overview" custom={false} />

      <section className="project-card" aria-labelledby="plan-progress">
        <h2 id="plan-progress">Progress</h2>
        {data.plans.items.length === 0 ? (
          <p>No active, paused or draft Plans.</p>
        ) : (
          <TableScroll caption="Open Plans: active, then paused, then draft">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">Status</th>
                <th scope="col">Progress</th>
              </tr>
            </thead>
            <tbody>
              {data.plans.items.map((plan) => (
                <tr key={plan.id}>
                  <td>
                    <Link href={planPath(project.id, plan.key)}>
                      {plan.key}: {plan.title}
                    </Link>
                  </td>
                  <td>
                    <PlanStatusText status={plan.status} />
                  </td>
                  <td>
                    <ProgressText progress={plan.progress} />
                  </td>
                </tr>
              ))}
            </tbody>
          </TableScroll>
        )}
        {!data.plans.complete && <Incomplete what="open Plans" />}
      </section>

      <section className="project-card" aria-labelledby="plan-blockers">
        <h2 id="plan-blockers">Blocked Tasks</h2>
        {data.blockers.items.length === 0 ? (
          <p>No blocked Tasks in open Plans.</p>
        ) : (
          <ul>
            {data.blockers.items.map((blocker) => (
              <li key={blocker.task.id}>
                <Link href={planPath(project.id, blocker.task.planKey)}>
                  {blocker.task.planKey} Task {blocker.task.position}: {blocker.task.title}
                </Link>
                {blocker.reason && <div className="intent">{blocker.reason}</div>}
                {blocker.blockedAt && (
                  <div className="meta">
                    Blocked <Timestamp date={blocker.blockedAt} asOf={asOf} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {!data.blockers.complete && <Incomplete what="blocked Tasks" />}
      </section>

      <section className="project-card" aria-labelledby="plan-dependencies">
        <h2 id="plan-dependencies">Dependencies</h2>
        <p className="muted">
          Unfinished backlog steps that wait for other steps (backlog revision{" "}
          {data.backlogRevision}).{" "}
          <Link href={backlogPath(project.id)}>Open Issues &amp; backlog</Link>
        </p>
        {data.dependencies.items.length === 0 ? (
          <p>No unfinished steps with prerequisites.</p>
        ) : (
          <ul>
            {data.dependencies.items.map((dependency) => (
              <li key={dependency.ref}>
                <code>{dependency.ref}</code> requires{" "}
                {dependency.requires.map((ref, index) => (
                  <span key={ref}>
                    {index > 0 && ", "}
                    <code>{ref}</code>
                  </span>
                ))}
                {dependency.waiting && <div className="intent">Waiting: {dependency.waiting}</div>}
              </li>
            ))}
          </ul>
        )}
        {!data.dependencies.complete && <Incomplete what="dependencies" />}
      </section>

      <section className="project-card" aria-labelledby="plan-decisions">
        <h2 id="plan-decisions">Recent decisions</h2>
        {data.decisions.items.length === 0 ? (
          <p>No decisions recorded yet.</p>
        ) : (
          <ul>
            {data.decisions.items.map((decision) => (
              <li key={decision.eventId}>
                <span className="decision-text">{decision.text}</span>
                <div className="meta">
                  <Link href={planPath(project.id, decision.planKey)}>{decision.planKey}</Link>
                  {" · "}
                  <AttributionText value={decision.actor} />{" "}
                  <Timestamp date={decision.createdAt} asOf={asOf} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {!data.decisions.complete && <Incomplete what="decisions" />}
      </section>

      <ScratchpadNotesSection data={data} path={path} cursors={cursors} />
      <ScratchpadHistorySection data={data} path={path} cursors={cursors} />
    </div>
  );
}
