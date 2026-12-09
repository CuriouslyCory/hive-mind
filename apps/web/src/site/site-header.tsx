import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "../design-system/logo";

export type SiteNavItem = { href: string; label: string };

export type SiteHeaderProps = {
  homeHref?: "/" | `#${string}`;
  nav?: readonly SiteNavItem[];
  children?: ReactNode;
};

export function SiteHeader({ homeHref = "/", nav, children }: SiteHeaderProps) {
  const logo = <Logo loading="eager" />;
  return (
    <header className="site-topbar">
      <div className="site-wrap site-topbar-inner">
        {homeHref === "/" ? (
          <Link className="site-home" href="/" aria-label="HiveMind home">
            {logo}
          </Link>
        ) : (
          <a className="site-home" href={homeHref} aria-label="HiveMind home">
            {logo}
          </a>
        )}
        {nav?.length ? (
          <nav className="site-nav" aria-label="Primary">
            {nav.map((item) => (
              <a key={item.href} className="site-nav-link" href={item.href}>
                {item.label}
              </a>
            ))}
          </nav>
        ) : null}
        {children ? <div className="site-topbar-right">{children}</div> : null}
      </div>
    </header>
  );
}
