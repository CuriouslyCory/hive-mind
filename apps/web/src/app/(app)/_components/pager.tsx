import type { Route } from "next";
import Link from "next/link";
import { buttonClassName } from "../../../design-system/button";
import { type CursorParams, withParams } from "./paths";

interface PagerProps {
  path: Route;
  current: CursorParams;
  param: string;
  nextCursor: string | null;
  label: string;
}

const PAGER_LINK = buttonClassName({ size: "sm" });

export function Pager({ path, current, param, nextCursor, label }: PagerProps) {
  const paged = current[param] !== undefined;
  if (!paged && nextCursor === null) return null;
  return (
    <nav className="pager" aria-label={`${label} pages`}>
      {paged && (
        <Link className={PAGER_LINK} href={withParams(path, { ...current, [param]: undefined })}>
          First page of {label}
        </Link>
      )}
      {nextCursor !== null && (
        <Link className={PAGER_LINK} href={withParams(path, { ...current, [param]: nextCursor })}>
          Next page of {label}
        </Link>
      )}
    </nav>
  );
}
