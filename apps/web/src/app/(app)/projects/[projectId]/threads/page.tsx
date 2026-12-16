import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadActiveThreads } from "../../../../../server/dashboard/board";
import { getDb } from "../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../server/login-session";
import { threadsPath } from "../../../_components/paths";
import { ThreadsView } from "../../../_components/threads-view";

type Props = PageProps<"/projects/[projectId]/threads">;

export const metadata: Metadata = { title: "Active threads · hive-mind" };

export default function ThreadsPage({ params }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading active threads…
          </p>
        }
      >
        <Threads params={params} />
      </Suspense>
    </div>
  );
}

async function Threads({ params }: Pick<Props, "params">) {
  const { projectId } = await params;
  const { user } = await requireFreshLoginSession(threadsPath(projectId));
  const { data } = await loadActiveThreads(getDb(), user.id, projectId);
  if (!data) notFound();
  return <ThreadsView data={data} />;
}
