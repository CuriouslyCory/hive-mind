import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadBacklogPage } from "../../../../../server/dashboard/board";
import { getDb } from "../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../server/login-session";
import { BacklogView } from "../../../_components/backlog-view";
import { backlogPath } from "../../../_components/paths";

type Props = PageProps<"/projects/[projectId]/backlog">;

export const metadata: Metadata = { title: "Issues & backlog · hive-mind" };

export default function BacklogPageRoute({ params }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading the backlog…
          </p>
        }
      >
        <Backlog params={params} />
      </Suspense>
    </div>
  );
}

async function Backlog({ params }: Pick<Props, "params">) {
  const { projectId } = await params;
  const { user } = await requireFreshLoginSession(backlogPath(projectId));
  const { data } = await loadBacklogPage(getDb(), user.id, projectId);
  if (!data) notFound();
  return <BacklogView data={data} />;
}
