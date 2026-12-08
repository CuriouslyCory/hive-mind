import "./site.css";
import type { ReactNode } from "react";
import { cx } from "../design-system/cx";
import { SiteFooter } from "./site-footer";

export type SitePageProps = {
  mainId: string;
  header: ReactNode;
  className?: string;
  mainClassName?: string;
  children: ReactNode;
};

export function SitePage({ mainId, header, className, mainClassName, children }: SitePageProps) {
  return (
    <div className={cx("hm-site", className)}>
      <a className="site-skip" href={`#${mainId}`}>
        Skip to main content
      </a>
      {header}
      <main id={mainId} tabIndex={-1} className={cx("site-main", mainClassName)}>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
