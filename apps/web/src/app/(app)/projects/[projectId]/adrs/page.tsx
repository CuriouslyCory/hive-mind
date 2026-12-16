import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { adrStatusParam, cursorParam, loadAdrList } from "../../../../../server/dashboard/queries";
import { getDb } from "../../../../../server/db";
import { requireFreshLoginSession } from "../../../../../server/login-session";
import { AdrListView } from "../../../_components/adr-list";
import { adrListPath, withParams } from "../../../_components/paths";

type Props = PageProps<"/projects/[projectId]/adrs">;

export const metadata: Metadata = { title: "ADRs · hive-mind" };

export default function AdrsPage({ params, searchParams }: Props) {
  return (
    <div>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading the ADRs…
          </p>
        }
      >
        <Adrs params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Adrs({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const { projectId } = await params;
  const query = await searchParams;
  const status = adrStatusParam(query.status);
  const cursors = {
    adrs: cursorParam(query.adrs),
    removed: cursorParam(query.removed),
    reserved: cursorParam(query.reserved),
  };
  const path = adrListPath(projectId);
  const { user } = await requireFreshLoginSession(withParams(path, { status, ...cursors }));
  const { data } = await loadAdrList(getDb(), user.id, projectId, { status, ...cursors });
  if (!data) notFound();
  return <AdrListView list={data} path={path} cursors={cursors} />;
}
