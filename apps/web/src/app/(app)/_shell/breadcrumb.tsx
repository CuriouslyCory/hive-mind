import type { Route } from "next";
import Link from "next/link";
import { Icon } from "../../../design-system/icon";

export type Crumb = { label: string; href?: Route };

export function Breadcrumb({ items }: { items: readonly Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="app-breadcrumb">
      <ol>
        {items.map((item, index) => (
          <li key={item.href ?? item.label}>
            {index > 0 ? <Icon name="chevron-right" size={16} className="app-crumb-sep" /> : null}
            {item.href === undefined ? (
              <span aria-current="page" className="app-crumb-current">
                {item.label}
              </span>
            ) : (
              <Link className="app-crumb-link" href={item.href}>
                {item.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
