import { homeHref } from "../../../server/dashboard/home-params";
import { type HomeParams, MAX_HOME_QUERY_LENGTH } from "../../../server/dashboard/home-types";

export const FILTER_DEBOUNCE_MS = 300;

const OWN_REQUEST_LIMIT = 8;

export function normalizeFilter(text: string): string {
  return text.trim().slice(0, MAX_HOME_QUERY_LENGTH).trim();
}

export interface FilterController {
  edit(text: string): void;
  submit(text: string): void;
  blur(): void;
  cancel(): void;
  rendered(params: HomeParams): string | null;
}

export function createFilterController(options: {
  params: HomeParams;
  navigate: (href: string) => void;
  debounceMs?: number;
}): FilterController {
  const debounceMs = options.debounceMs ?? FILTER_DEBOUNCE_MS;
  let params = options.params;
  let requested = params.q;
  let pending: { text: string; timer: ReturnType<typeof setTimeout> } | null = null;
  const own: string[] = [];

  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  function apply(text: string) {
    cancel();
    const q = normalizeFilter(text);
    if (q === requested) return;
    requested = q;
    const href = homeHref(params, { q });
    own.push(href);
    if (own.length > OWN_REQUEST_LIMIT) own.shift();
    options.navigate(href);
  }

  return {
    edit(text) {
      cancel();
      pending = { text, timer: setTimeout(() => apply(text), debounceMs) };
    },
    submit: apply,
    blur() {
      if (pending) apply(pending.text);
    },
    cancel,
    rendered(next) {
      params = next;
      const index = own.indexOf(homeHref(next));
      if (index !== -1) {
        own.splice(0, index + 1);
        return null;
      }
      cancel();
      own.length = 0;
      requested = next.q;
      return next.q;
    },
  };
}
