import "./app-shell.css";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { Logo } from "../../../design-system/logo";
import { ThemeSwitch } from "../../../site/theme-switch";
import { AppNav, type AppNavItem, AppNavView } from "./app-nav";

export const APP_MAIN_ID = "app-main";

export function appNavItems(nodeEnv: string | undefined = process.env.NODE_ENV): AppNavItem[] {
  const items: AppNavItem[] = [{ href: "/", label: "Dashboard" }];
  if (nodeEnv === "development") items.push({ href: "/tracker", label: "Tracker" });
  return items;
}

export function AppShell({
  viewer,
  navItems = appNavItems(),
  children,
}: {
  viewer?: ReactNode;
  navItems?: readonly AppNavItem[];
  children: ReactNode;
}) {
  return (
    <div className="app-shell">
      <a className="app-skip" href={`#${APP_MAIN_ID}`}>
        Skip to main content
      </a>
      <header className="app-topbar">
        <div className="app-wrap app-topbar-inner">
          <Link className="app-home" href="/" aria-label="HiveMind home">
            <Logo height={24} loading="eager" />
          </Link>
          <Suspense fallback={<AppNavView items={navItems} pathname={null} />}>
            <AppNav items={navItems} />
          </Suspense>
          <div className="app-topbar-right">
            <ThemeSwitch />
            {viewer}
          </div>
        </div>
      </header>
      <main id={APP_MAIN_ID} tabIndex={-1} className="app-wrap app-main">
        {children}
      </main>
    </div>
  );
}
