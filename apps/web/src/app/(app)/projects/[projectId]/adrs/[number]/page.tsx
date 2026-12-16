import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { loadAdrDetail } from "../../../../../../server/dashboard/queries";
import { getDb } from "../../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../../server/login-session";
import { AdrDetailView } from "../../../../_components/adr-detail";
import { adrListPath } from "../../../../_components/paths";

type Props = PageProps<"/projects/[projectId]/adrs/[number]">;

export const metadata: Metadata = { title: "ADR · hive-mind" };

export default function AdrPage({ params }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading the ADR…
          </p>
        }
      >
        <Adr params={params} />
      </Suspense>
    </div>
  );
}

async function Adr({ params }: Pick<Props, "params">) {
  const { projectId, number } = await params;
  const { user } = await requireFreshLoginSession(
    `${adrListPath(projectId)}/${encodeURIComponent(number)}`,
  );
  const { data } = await loadAdrDetail(getDb(), user.id, projectId, number);
  if (!data) notFound();
  return <AdrDetailView detail={data} />;
}
