export const REPEAT_WINDOW_MS = 500;

export interface InterruptHandlerOptions {
  exit: (code: number) => void;
  now?: () => number;
  windowMs?: number;
}

export interface InterruptHandler {
  readonly signal: AbortSignal;
  handle(name: string): void;
}

export function createInterruptHandler(options: InterruptHandlerOptions): InterruptHandler {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? REPEAT_WINDOW_MS;
  const controller = new AbortController();
  let first: { name: string; at: number } | null = null;
  return {
    signal: controller.signal,
    handle(name) {
      if (first === null) {
        first = { name, at: now() };
        controller.abort(new Error(`received ${name}`));
        return;
      }
      if (name === first.name && now() - first.at < windowMs) return;
      options.exit(130);
    },
  };
}
