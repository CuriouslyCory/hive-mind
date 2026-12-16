import type { ComponentPropsWithRef, ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./icon";

export type AlertTone = "info" | "warning" | "success" | "danger";

const toneIcons: Record<AlertTone, IconName> = {
  info: "info",
  warning: "alert",
  success: "check",
  danger: "alert",
};

export type AlertProps = Omit<ComponentPropsWithRef<"div">, "title" | "role"> & {
  tone?: AlertTone;
  live?: boolean;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
};

function AlertBody({ children }: { children: ReactNode }) {
  if (children === undefined || children === null || children === false) return null;
  if (typeof children === "string" || typeof children === "number") {
    return <p className="hm-alert-body">{children}</p>;
  }
  return <div className="hm-alert-body">{children}</div>;
}

export function Alert({
  tone = "info",
  live = true,
  title,
  action,
  className,
  children,
  ...rest
}: AlertProps) {
  return (
    <div
      {...rest}
      role={live ? (tone === "danger" ? "alert" : "status") : "note"}
      className={cx("hm-alert", `hm-alert-${tone}`, className)}
    >
      <Icon name={toneIcons[tone]} />
      <div>
        {title ? <p className="hm-alert-title">{title}</p> : null}
        <AlertBody>{children}</AlertBody>
      </div>
      {action ? <div className="hm-alert-action">{action}</div> : null}
    </div>
  );
}
