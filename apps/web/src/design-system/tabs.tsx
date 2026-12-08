"use client";

import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { cx } from "./cx";

export type TabItem = {
  value: string;
  label: ReactNode;
  count?: number;
  panel?: ReactNode;
};

export type TabsProps = {
  items: readonly TabItem[];
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  activation?: "automatic" | "manual";
  id?: string;
  controls?: string;
};

export function tabElementId(base: string, index: number): string {
  return `${base}-tab-${index}`;
}

export function tabKeyAction(
  key: string,
  index: number,
  count: number,
  activation: "automatic" | "manual" = "automatic",
): { focus: number; select: boolean } | null {
  const target = tabIndexForKey(key, index, count);
  if (target === null) return null;
  return { focus: target, select: activation === "automatic" };
}

export function tabIndexForKey(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  switch (key) {
    case "ArrowRight":
      return index >= last ? 0 : index + 1;
    case "ArrowLeft":
      return index <= 0 ? last : index - 1;
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

export function Tabs({
  items,
  defaultValue,
  value,
  onChange,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  activation = "automatic",
  id,
  controls,
}: TabsProps) {
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const [ownValue, setOwnValue] = useState(defaultValue ?? items[0]?.value);
  const selected = value ?? ownValue;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasPanels = items.some((item) => item.panel !== undefined);
  const selectedIndex = items.findIndex((item) => item.value === selected);
  const focusableIndex = selectedIndex === -1 ? 0 : selectedIndex;

  const tabId = (index: number) => tabElementId(baseId, index);
  const panelId = (index: number) => `${baseId}-panel-${index}`;

  function select(next: string) {
    if (value === undefined) setOwnValue(next);
    if (next !== selected) onChange?.(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const action = tabKeyAction(event.key, index, items.length, activation);
    if (action === null) return;
    event.preventDefault();
    const item = items[action.focus];
    if (!item) return;
    if (action.select) select(item.value);
    tabRefs.current[action.focus]?.focus();
  }

  const tablist = (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cx("hm-tabs", className)}
    >
      {items.map((item, index) => {
        const isSelected = item.value === selected;
        return (
          <button
            key={item.value}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            id={tabId(index)}
            aria-selected={isSelected}
            aria-controls={hasPanels ? panelId(index) : controls}
            tabIndex={index === focusableIndex ? 0 : -1}
            className="hm-tab"
            onClick={() => select(item.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {item.label}
            {item.count === undefined ? null : (
              <>
                <span className="hm-sr-only">, </span>
                <span className="hm-tab-count">{item.count}</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );

  if (!hasPanels) return tablist;

  return (
    <>
      {tablist}
      {items.map((item, index) => (
        <div
          key={item.value}
          role="tabpanel"
          id={panelId(index)}
          aria-labelledby={tabId(index)}
          hidden={item.value !== selected}
          className="hm-tabpanel"
        >
          {item.panel}
        </div>
      ))}
    </>
  );
}
