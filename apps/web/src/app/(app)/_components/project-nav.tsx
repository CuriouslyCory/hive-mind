"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  adrListPath,
  backlogPath,
  projectPath,
  projectPlanPath,
  scratchpadsPath,
  threadsPath,
} from "./paths";

interface NavItem {
  label: string;
  href: Route;
  exact: boolean;
}

function navItems(projectId: string): NavItem[] {
  return [
    { label: "Overview", href: projectPath(projectId), exact: true },
    { label: "Active threads", href: threadsPath(projectId), exact: true },
    { label: "Issues & backlog", href: backlogPath(projectId), exact: true },
    { label: "Project plan", href: projectPlanPath(projectId), exact: true },
    { label: "Scratchpads", href: scratchpadsPath(projectId), exact: false },
    { label: "ADRs", href: adrListPath(projectId), exact: false },
  ];
}

export function isCurrentSection(
  pathname: string | null,
  item: { href: string; exact: boolean },
): boolean {
  if (pathname === null) return false;
  return item.exact ? pathname === item.href : pathname.startsWith(item.href);
}

export function ProjectNav({ projectId }: { projectId: string }) {
  const pathname: string | null = usePathname();
  return (
    <nav className="project-nav" aria-label="Project sections">
      <ul>
        {navItems(projectId).map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={isCurrentSection(pathname, item) ? "page" : undefined}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
