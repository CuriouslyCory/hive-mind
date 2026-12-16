import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadScratchpadList } from "../../../../../server/dashboard/board";
import { cursorParam } from "../../../../../server/dashboard/queries";
import { getDb } from "../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../server/login-session";
import { PadListView } from "../../../_components/pad-list-view";
import { scratchpadsPath, withParams } from "../../../_components/paths";

type Props = PageProps<"/projects/[projectId]/pads">;

export const metadata: Metadata = { title: "Scratchpads · hive-mind" };

export default function ScratchpadsRoute({ params, searchParams }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading scratchpads…
          </p>
        }
      >
        <Scratchpads params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Scratchpads({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const { projectId } = await params;
  const query = await searchParams;
  const cursors = { archived: cursorParam(query.archived) };
  const { user } = await requireFreshLoginSession(withParams(scratchpadsPath(projectId), cursors));
  const { data } = await loadScratchpadList(getDb(), user.id, projectId, cursors);
  if (!data) notFound();
  return <PadListView data={data} cursors={cursors} />;
}
