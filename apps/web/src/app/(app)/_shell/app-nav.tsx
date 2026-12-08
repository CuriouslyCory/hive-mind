"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

export type AppNavItem = { href: Route; label: string };

export function navItemCurrent(href: string, pathname: string): "page" | "true" | undefined {
  if (pathname === href) return "page";
  const section = href === "/" ? "/projects/" : `${href}/`;
  return pathname.startsWith(section) ? "true" : undefined;
}

export function AppNav({ items }: { items: readonly AppNavItem[] }) {
  return <AppNavView items={items} pathname={usePathname()} />;
}

export function AppNavView({
  items,
  pathname,
}: {
  items: readonly AppNavItem[];
  pathname: string | null;
}) {
  return (
    <nav className="app-nav" aria-label="Primary">
      {items.map((item) => (
        <Link
          key={item.href}
          className="app-nav-link"
          href={item.href}
          aria-current={pathname === null ? undefined : navItemCurrent(item.href, pathname)}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
