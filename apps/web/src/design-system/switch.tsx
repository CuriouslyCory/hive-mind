"use client";

import { type ButtonHTMLAttributes, type ReactNode, useState } from "react";
import { cx } from "./cx";

export type SwitchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "type" | "role" | "children" | "defaultChecked"
> & {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: ReactNode;
};

export function switchToggle({
  on,
  controlled,
  disabled,
}: {
  on: boolean;
  controlled: boolean;
  disabled?: boolean;
}): { checked: boolean; storeOwnState: boolean } | null {
  if (disabled) return null;
  return { checked: !on, storeOwnState: !controlled };
}

export function Switch({
  checked,
  defaultChecked = false,
  onChange,
  label,
  disabled,
  className,
  onClick,
  ...rest
}: SwitchProps) {
  const [ownChecked, setOwnChecked] = useState(defaultChecked);
  const controlled = typeof checked === "boolean";
  const on = controlled ? checked : ownChecked;
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      className={cx("hm-switch", className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        const toggle = switchToggle({ on, controlled, disabled });
        if (!toggle) return;
        if (toggle.storeOwnState) setOwnChecked(toggle.checked);
        onChange?.(toggle.checked);
      }}
    >
      <span className="hm-switch-track">
        <span className="hm-switch-thumb" />
      </span>
      {label ? <span>{label}</span> : null}
    </button>
  );
}
