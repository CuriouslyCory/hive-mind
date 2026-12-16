import type { ReactNode } from "react";
import { ScrollRegion } from "../../../components/dashboard/scroll-region";

export function TableScroll({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <ScrollRegion label={caption} className="table-scroll">
      <table>
        <caption className="hm-sr-only">{caption}</caption>
        {children}
      </table>
    </ScrollRegion>
  );
}
