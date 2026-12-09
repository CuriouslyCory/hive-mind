import "../design-system/styles.css";
import type { Metadata } from "next";
import { cx } from "../design-system/cx";
import { designSystemFontClassName } from "../design-system/fonts";

export const metadata: Metadata = {
  title: "hive-mind",
  description:
    "A shared, live view of project state for coding agents working on the same codebase.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" data-theme="system" className={cx("hm-root", designSystemFontClassName)}>
      <body>{children}</body>
    </html>
  );
}
