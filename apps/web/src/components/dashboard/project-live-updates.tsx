"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { Alert } from "../../design-system/alert";
import { Button } from "../../design-system/button";
import type { LiveUpdateScope } from "../../lib/project-event-filters";
import {
  createProjectEventStream,
  type ProjectEventStreamSnapshot,
} from "../../lib/project-event-stream";
import {
  createProjectLiveRegistry,
  type ProjectLiveRegistry,
} from "../../lib/project-live-registry";

const REFRESH_SETTLE_TIMEOUT_MS = 20_000;

const LiveSnapshotContext = createContext<ProjectEventStreamSnapshot | null>(null);
export const LiveRegistryContext = createContext<ProjectLiveRegistry | null>(null);

export function useProjectLiveSnapshot(): ProjectEventStreamSnapshot | null {
  return useContext(LiveSnapshotContext);
}

const serverSnapshot = () => null;

export function ProjectLiveUpdates({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const waiters = useRef<(() => void)[]>([]);
  const sawPending = useRef(false);

  const refresh = useCallback(
    () =>
      new Promise<void>((resolve) => {
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(settle, REFRESH_SETTLE_TIMEOUT_MS);
        waiters.current.push(settle);
        startTransition(() => {
          router.refresh();
        });
      }),
    [router],
  );

  useEffect(() => {
    if (isPending) {
      sawPending.current = true;
      return;
    }
    if (!sawPending.current) return;
    sawPending.current = false;
    for (const settle of waiters.current.splice(0)) settle();
  }, [isPending]);

  const latestRefresh = useRef(refresh);
  useEffect(() => {
    latestRefresh.current = refresh;
  });

  const [registry] = useState(() =>
    createProjectLiveRegistry({
      createStream: (request) =>
        createProjectEventStream({ ...request, refresh: () => latestRefresh.current() }),
    }),
  );

  useEffect(() => {
    registry.attach();
    return () => {
      registry.detach();
      for (const settle of waiters.current.splice(0)) settle();
    };
  }, [registry]);

  const snapshot = useSyncExternalStore(registry.subscribe, registry.getSnapshot, serverSnapshot);

  return (
    <LiveRegistryContext value={registry}>
      <LiveSnapshotContext value={snapshot}>
        <Suspense fallback={null}>
          <PathnameReporter registry={registry} />
        </Suspense>
        {children}
      </LiveSnapshotContext>
    </LiveRegistryContext>
  );
}

function PathnameReporter({ registry }: { registry: ProjectLiveRegistry }) {
  const pathname = usePathname();
  useEffect(() => {
    registry.navigated(pathname);
  }, [registry, pathname]);
  return null;
}

export function ProjectLivePage({
  projectId,
  cursor,
  scope,
  asOf,
}: {
  projectId: string;
  cursor: string;
  scope: LiveUpdateScope;
  asOf: Date;
}) {
  const registry = useContext(LiveRegistryContext);
  const id = useId();
  const asOfMs = asOf.getTime();

  useEffect(() => {
    registry?.register(id, { projectId, cursor, scope, asOf: asOfMs });
  }, [registry, id, projectId, cursor, scope, asOfMs]);

  useEffect(() => {
    if (!registry) return;
    return () => registry.unregister(id);
  }, [registry, id]);

  return null;
}

export function ProjectLiveContent({ children }: { children: ReactNode }) {
  const snapshot = useProjectLiveSnapshot();
  if (snapshot?.status.kind !== "access-lost") return children;
  return (
    <div data-testid="project-access-lost">
      <Alert
        tone="danger"
        title={
          snapshot.status.code === "UNAUTHORIZED"
            ? "Your sign-in has ended, so this Project is hidden."
            : "You no longer have access to this Project, so it is hidden."
        }
        action={
          <Button size="sm" href="/">
            Go to all Projects
          </Button>
        }
      />
    </div>
  );
}
