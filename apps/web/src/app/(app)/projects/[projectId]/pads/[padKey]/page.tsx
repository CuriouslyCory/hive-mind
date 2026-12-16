import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadScratchpad } from "../../../../../../server/dashboard/board";
import { cursorParam } from "../../../../../../server/dashboard/queries";
import { getDb } from "../../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../../server/login-session";
import { PadDetailView } from "../../../../_components/pad-detail-view";
import { scratchpadPath, withParams } from "../../../../_components/paths";

type Props = PageProps<"/projects/[projectId]/pads/[padKey]">;

export const metadata: Metadata = { title: "Scratchpad · hive-mind" };

export default function ScratchpadRoute({ params, searchParams }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading the scratchpad…
          </p>
        }
      >
        <Scratchpad params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Scratchpad({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const { projectId, padKey } = await params;
  const query = await searchParams;
  const cursors = { notes: cursorParam(query.notes), revisions: cursorParam(query.revisions) };
  const path = scratchpadPath(projectId, padKey);
  const { user } = await requireFreshLoginSession(withParams(path, cursors));
  const { data } = await loadScratchpad(getDb(), user.id, projectId, padKey, cursors);
  if (!data) notFound();
  return <PadDetailView data={data} path={path} cursors={cursors} />;
}
