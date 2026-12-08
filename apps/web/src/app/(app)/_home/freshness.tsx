"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { shortDuration } from "./format";
import { createHomeFreshness, type HomeFreshnessSnapshot } from "./freshness-controller";

export type FreshnessState = "live" | "updating" | "offline";

export const FRESHNESS_WORDS: Record<FreshnessState, string> = {
  live: "Live",
  updating: "Live",
  offline: "Offline",
};

const SERVER_SNAPSHOT: HomeFreshnessSnapshot = { online: true, receivedAt: null };

export function Freshness({ asOf }: { asOf: string }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [freshness] = useState(() =>
    createHomeFreshness({ refresh: () => startTransition(() => router.refresh()) }),
  );
  const { online, receivedAt } = useSyncExternalStore(
    freshness.subscribe,
    freshness.getSnapshot,
    () => SERVER_SNAPSHOT,
  );
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    freshness.receive(asOf);
  }, [freshness, asOf]);

  useEffect(() => {
    if (!refreshing) freshness.settle();
  }, [freshness, refreshing]);

  useEffect(() => {
    freshness.start();
    return () => freshness.stop();
  }, [freshness]);

  useEffect(() => {
    void receivedAt;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, [receivedAt]);

  const state: FreshnessState = !online ? "offline" : refreshing ? "updating" : "live";
  const age =
    now === null || receivedAt === null ? null : Math.max(0, Math.round((now - receivedAt) / 1000));

  return <FreshnessView state={state} asOf={asOf} ageSeconds={age} />;
}

export function FreshnessView({
  state,
  asOf,
  ageSeconds,
}: {
  state: FreshnessState;
  asOf: string;
  ageSeconds: number | null;
}) {
  return (
    <span className="home-freshness" data-state={state} data-testid="home-freshness">
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <polygon points="12,3 19.79,7.5 19.79,16.5 12,21 4.21,16.5 4.21,7.5" fill="currentColor" />
      </svg>
      <output aria-live="polite">{FRESHNESS_WORDS[state]}</output>
      {ageSeconds !== null ? (
        <span>
          {" · "}
          {state === "offline" ? "showing data read " : "read "}
          <time dateTime={asOf}>
            {ageSeconds < 2 ? "just now" : `${shortDuration(ageSeconds)} ago`}
          </time>
        </span>
      ) : null}
      {state === "updating" ? <span aria-hidden="true"> · Updating…</span> : null}
    </span>
  );
}
