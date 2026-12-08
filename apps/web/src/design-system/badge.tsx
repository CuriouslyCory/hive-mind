import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export type BadgeTone = "neutral" | "honey" | "success" | "danger" | "info";

export type BadgeProps = Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
  tone?: BadgeTone;
  pill?: boolean;
  buzzing?: boolean;
  children?: ReactNode;
};

export function Badge({
  tone = "neutral",
  pill,
  buzzing,
  className,
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      {...rest}
      className={cx(
        "hm-badge",
        `hm-badge-${tone}`,
        pill && "hm-badge-pill",
        buzzing && "hm-badge-buzzing",
        className,
      )}
    >
      {children}
    </span>
  );
}
