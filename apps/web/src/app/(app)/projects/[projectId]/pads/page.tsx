import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadScratchpadList } from "../../../../../server/dashboard/board";
import { getDb } from "../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../server/login-session";
import { PadListView } from "../../../_components/pad-list-view";
import { scratchpadsPath } from "../../../_components/paths";

type Props = PageProps<"/projects/[projectId]/pads">;

export const metadata: Metadata = { title: "Scratchpads · hive-mind" };

export default function ScratchpadsRoute({ params }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading scratchpads…
          </p>
        }
      >
        <Scratchpads params={params} />
      </Suspense>
    </div>
  );
}

async function Scratchpads({ params }: Pick<Props, "params">) {
  const { projectId } = await params;
  const { user } = await requireFreshLoginSession(scratchpadsPath(projectId));
  const { data } = await loadScratchpadList(getDb(), user.id, projectId);
  if (!data) notFound();
  return <PadListView data={data} />;
}
