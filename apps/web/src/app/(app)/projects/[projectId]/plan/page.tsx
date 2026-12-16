import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadProjectPlan } from "../../../../../server/dashboard/board";
import { cursorParam } from "../../../../../server/dashboard/queries";
import { getDb } from "../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../server/login-session";
import { projectPlanPath, withParams } from "../../../_components/paths";
import { ProjectPlanView } from "../../../_components/project-plan-view";

type Props = PageProps<"/projects/[projectId]/plan">;

export const metadata: Metadata = { title: "Project plan · hive-mind" };

export default function ProjectPlanRoute({ params, searchParams }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading the Project plan…
          </p>
        }
      >
        <ProjectPlan params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function ProjectPlan({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const { projectId } = await params;
  const query = await searchParams;
  const cursors = { notes: cursorParam(query.notes), revisions: cursorParam(query.revisions) };
  const path = projectPlanPath(projectId);
  const { user } = await requireFreshLoginSession(withParams(path, cursors));
  const { data } = await loadProjectPlan(getDb(), user.id, projectId, cursors);
  if (!data) notFound();
  return <ProjectPlanView data={data} path={path} cursors={cursors} />;
}
