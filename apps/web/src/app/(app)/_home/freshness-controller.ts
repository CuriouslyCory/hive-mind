export const HOME_REFRESH_MS = 15_000;

export const HOME_CATCH_UP_MS = 5_000;

export const HOME_REFRESH_TIMEOUT_MS = 20_000;

const RECEIPT_LOG_CAPACITY = 64;

export type Receipt = {
  receivedAt: number;
  fresh: boolean;
  older: boolean;
};

export interface ReceiptLog {
  receive(asOf: string, now: number): Receipt;
}

export function createReceiptLog(capacity = RECEIPT_LOG_CAPACITY): ReceiptLog {
  const times = new Map<string, number>();
  let newest = Number.NEGATIVE_INFINITY;
  return {
    receive(asOf, now) {
      const at = Date.parse(asOf);
      const older = at < newest;
      const known = times.get(asOf);
      if (known !== undefined) return { receivedAt: known, fresh: false, older };
      if (older) {
        return { receivedAt: Math.min(now, ...times.values()), fresh: false, older };
      }
      times.set(asOf, now);
      if (times.size > capacity) {
        const first = times.keys().next();
        if (!first.done) times.delete(first.value);
      }
      if (!Number.isNaN(at)) newest = at;
      return { receivedAt: now, fresh: true, older: false };
    },
  };
}

const sharedReceiptLog = createReceiptLog();

type DocumentLike = {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

type WindowLike = {
  readonly navigator: { readonly onLine: boolean };
  addEventListener(type: "online" | "offline", listener: () => void): void;
  removeEventListener(type: "online" | "offline", listener: () => void): void;
};

export type HomeFreshnessOptions = {
  refresh: () => void;
  intervalMs?: number;
  catchUpMs?: number;
  timeoutMs?: number;
  now?: () => number;
  document?: DocumentLike | null;
  window?: WindowLike | null;
  log?: ReceiptLog;
};

export type HomeFreshnessSnapshot = {
  online: boolean;
  receivedAt: number | null;
};

export interface HomeFreshness {
  receive(asOf: string): void;
  start(): void;
  stop(): void;
  settle(): void;
  getSnapshot(): HomeFreshnessSnapshot;
  subscribe(listener: () => void): () => void;
}

export function createHomeFreshness(options: HomeFreshnessOptions): HomeFreshness {
  const intervalMs = options.intervalMs ?? HOME_REFRESH_MS;
  const catchUpMs = options.catchUpMs ?? HOME_CATCH_UP_MS;
  const timeoutMs = options.timeoutMs ?? HOME_REFRESH_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const log = options.log ?? sharedReceiptLog;

  let snapshot: HomeFreshnessSnapshot = { online: true, receivedAt: null };
  const listeners = new Set<() => void>();
  let doc: DocumentLike | null = null;
  let win: WindowLike | null = null;
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingSince: number | null = null;
  let older = false;

  function update(patch: Partial<HomeFreshnessSnapshot>) {
    const next = { ...snapshot, ...patch };
    if (next.online === snapshot.online && next.receivedAt === snapshot.receivedAt) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  const visible = () => doc === null || doc.visibilityState === "visible";
  const online = () => win === null || win.navigator.onLine;
  const running = () => started && visible() && online();
  const age = () =>
    snapshot.receivedAt === null ? Number.POSITIVE_INFINITY : now() - snapshot.receivedAt;

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function schedule(delay: number) {
    clearTimer();
    if (running()) timer = setTimeout(refresh, Math.max(0, delay));
  }

  function refresh() {
    clearTimer();
    if (!running()) return;
    if (pendingSince === null || now() - pendingSince >= timeoutMs) {
      pendingSince = now();
      options.refresh();
    }
    schedule(intervalMs);
  }

  function catchUp(minAge: number) {
    if (!running()) {
      clearTimer();
      return;
    }
    const current = age();
    if (older || current >= minAge) refresh();
    else schedule(intervalMs - current);
  }

  const onVisibility = () => catchUp(catchUpMs);
  const onOnline = () => {
    update({ online: true });
    catchUp(catchUpMs);
  };
  const onOffline = () => {
    update({ online: false });
    clearTimer();
  };

  return {
    receive(asOf) {
      const receipt = log.receive(asOf, now());
      older = receipt.older;
      update({ receivedAt: receipt.receivedAt });
      if (receipt.fresh) {
        pendingSince = null;
        schedule(intervalMs);
      } else if (older && started) {
        refresh();
      }
    },
    start() {
      if (started) return;
      started = true;
      doc = options.document === undefined ? globalThis.document : options.document;
      win = options.window === undefined ? globalThis.window : options.window;
      doc?.addEventListener("visibilitychange", onVisibility);
      win?.addEventListener("online", onOnline);
      win?.addEventListener("offline", onOffline);
      update({ online: online() });
      catchUp(intervalMs);
    },
    stop() {
      if (!started) return;
      started = false;
      clearTimer();
      doc?.removeEventListener("visibilitychange", onVisibility);
      win?.removeEventListener("online", onOnline);
      win?.removeEventListener("offline", onOffline);
    },
    settle() {
      pendingSince = null;
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
