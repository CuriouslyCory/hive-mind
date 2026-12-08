import { CLI_ERROR_CODES, CliError } from "./errors.ts";

export interface Clock {
  now(): number;
  today(): string;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export function cancelledError(cause?: unknown): CliError {
  return new CliError(CLI_ERROR_CODES.cancelled, "Cancelled.", { cause });
}

export function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  today: () => localDate(new Date()),
  sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(cancelledError(signal.reason));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(cancelledError(signal.reason));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  },
};
