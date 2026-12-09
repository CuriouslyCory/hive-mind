import { Suspense } from "react";
import { AppShell } from "./_shell/app-shell";
import { Viewer } from "./_shell/viewer";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <AppShell
      viewer={
        <Suspense fallback={null}>
          <Viewer />
        </Suspense>
      }
    >
      {children}
    </AppShell>
  );
}
