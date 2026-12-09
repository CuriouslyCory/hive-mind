import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export type CardVariant = "default" | "hive";

export type CardProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  variant?: CardVariant;
  interactive?: boolean;
  selected?: boolean;
  eyebrow?: ReactNode;
  title?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  footer?: ReactNode;
  children?: ReactNode;
};

export function Card({
  variant = "default",
  interactive,
  selected,
  eyebrow,
  title,
  headingLevel = 3,
  footer,
  className,
  children,
  ...rest
}: CardProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div
      {...rest}
      className={cx(
        "hm-card",
        variant !== "default" && `hm-card-${variant}`,
        interactive && "hm-card-interactive",
        selected && "hm-card-selected",
        className,
      )}
    >
      {eyebrow ? <p className="hm-card-eyebrow">{eyebrow}</p> : null}
      {title ? <Heading className="hm-card-title">{title}</Heading> : null}
      {typeof children === "string" ? (
        <p className="hm-card-body hm-muted">{children}</p>
      ) : (
        children
      )}
      {footer ? <div className="hm-card-footer">{footer}</div> : null}
    </div>
  );
}
