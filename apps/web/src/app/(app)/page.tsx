import "./_home/home.css";
import type { Metadata } from "next";
import { Suspense } from "react";
import { loadHomeDashboard } from "../../server/dashboard/home";
import { homeHref, parseHomeParams } from "../../server/dashboard/home-params";
import { getDb } from "../../server/db";
import { requireFreshLoginSession } from "../../server/login-session";
import { HOME_VIEW_TITLES } from "./_home/format";
import { HomeView } from "./_home/home-view";

export async function generateMetadata({ searchParams }: PageProps<"/">): Promise<Metadata> {
  const { view } = parseHomeParams(await searchParams);
  return { title: `${HOME_VIEW_TITLES[view]} · hive-mind` };
}

export default function HomePage({ searchParams }: PageProps<"/">) {
  return (
    <div className="hm-home">
      <Suspense
        fallback={
          <p role="status" className="app-loading">
            Loading your dashboard…
          </p>
        }
      >
        <Home searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Home({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const params = parseHomeParams(await searchParams);
  const { user } = await requireFreshLoginSession(homeHref(params));
  const dashboard = await loadHomeDashboard(getDb(), { id: user.id, name: user.name }, params);
  return <HomeView dashboard={dashboard} />;
}
