import type { Route } from "next";
import { ProjectLivePage } from "../../../components/dashboard/project-live-updates";
import { Badge } from "../../../design-system/badge";
import type { ScratchpadPageData } from "../../../server/dashboard/board";
import { formatUtc } from "./format";
import { type CursorParams, scratchpadsPath } from "./paths";
import { ProjectHeading } from "./project-heading";
import {
  ScratchpadBodySection,
  ScratchpadHistorySection,
  ScratchpadNotesSection,
} from "./scratchpad-sections";

export function PadDetailView({
  data,
  path,
  cursors,
}: {
  data: ScratchpadPageData;
  path: Route;
  cursors: CursorParams;
}) {
  const { project, asOf, scratchpad } = data;
  return (
    <div data-testid="pad-detail">
      <ProjectLivePage
        projectId={project.id}
        cursor={data.feedCursor}
        asOf={asOf}
        scope={{ kind: "scratchpad", scratchpadId: scratchpad.id }}
      />
      <ProjectHeading
        project={project}
        asOf={asOf}
        trail={[
          { label: "Scratchpads", href: scratchpadsPath(project.id) },
          { label: scratchpad.key },
        ]}
        title={scratchpad.title}
      />
      <p className="project-note">
        <code>{scratchpad.key}</code>{" "}
        {scratchpad.pinnedPosition !== null && (
          <Badge tone="honey">Pinned {scratchpad.pinnedPosition} in the briefing</Badge>
        )}
        {scratchpad.archivedAt && (
          <Badge tone="neutral">Archived {formatUtc(scratchpad.archivedAt)}</Badge>
        )}
        {scratchpad.purpose && <span className="pad-purpose"> {scratchpad.purpose}</span>}
      </p>
      <ScratchpadBodySection data={data} label="scratchpad" heading="Body" custom />
      <ScratchpadNotesSection data={data} path={path} cursors={cursors} />
      <ScratchpadHistorySection data={data} path={path} cursors={cursors} />
    </div>
  );
}
