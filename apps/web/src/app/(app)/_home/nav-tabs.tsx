"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { type ReactNode, useId, useOptimistic, useTransition } from "react";
import { type TabItem, Tabs, tabElementId } from "../../../design-system/tabs";

export type NavTabItem = Omit<TabItem, "panel"> & {
  href: string;
};

export function NavTabs({
  items,
  value,
  className,
  wrapperClassName,
  panelId,
  controls,
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: {
  items: readonly NavTabItem[];
  value: string;
  className?: string;
  wrapperClassName?: string;
  panelId?: string;
  controls?: string;
  children?: ReactNode;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [selected, setSelected] = useOptimistic(value);
  const id = useId();
  const shown = Math.max(
    0,
    items.findIndex((item) => item.value === value),
  );

  const tablist = (
    <Tabs
      id={id}
      className={className}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      activation="manual"
      controls={children === undefined ? controls : panelId}
      items={items.map(({ href: _href, ...item }) => item)}
      value={selected}
      onChange={(next) => {
        const item = items.find((candidate) => candidate.value === next);
        if (!item) return;
        startTransition(() => {
          setSelected(next);
          router.replace(item.href as Route, { scroll: false });
        });
      }}
    />
  );
  const tabs = wrapperClassName ? <div className={wrapperClassName}>{tablist}</div> : tablist;
  if (children === undefined) return tabs;
  return (
    <>
      {tabs}
      <div role="tabpanel" id={panelId} aria-labelledby={tabElementId(id, shown)}>
        {children}
      </div>
    </>
  );
}
