import { getTrackerSnapshot } from "@hivemind/tracker";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getDb } from "../../../server/db";
import { requireTrackerAccess } from "../../../server/tracker-access";
import { trackerTab } from "./_components/tabs";
import { TrackerWorkspace } from "./_components/tracker-workspace";
import "./tracker.css";

export const metadata: Metadata = {
  title: "Development tracker · hive-mind",
  robots: { index: false, follow: false },
};

export default function TrackerPage({ searchParams }: PageProps<"/tracker">) {
  if (process.env.NODE_ENV !== "development") notFound();
  return (
    <div className="tracker">
      <h1>Development tracker</h1>
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading the tracker…
          </p>
        }
      >
        <Tracker searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Tracker({ searchParams }: { searchParams: PageProps<"/tracker">["searchParams"] }) {
  const tab = trackerTab((await searchParams).tab);
  await requireTrackerAccess(`/tracker?tab=${tab}`);
  const snapshot = await getTrackerSnapshot(getDb());
  return <TrackerWorkspace snapshot={snapshot} initialTab={tab} />;
}
