import Link from "next/link";
import { ProjectLivePage } from "../../../components/dashboard/project-live-updates";
import type { ScratchpadListPage, ScratchpadSummaryView } from "../../../server/dashboard/board";
import { AttributionText, Timestamp } from "./format";
import { Pager } from "./pager";
import {
  backlogPath,
  type CursorParams,
  projectPlanPath,
  scratchpadPath,
  scratchpadsPath,
  threadsPath,
} from "./paths";
import { ProjectHeading } from "./project-heading";
import { TableScroll } from "./table-scroll";

function PadTable({
  projectId,
  items,
  asOf,
  caption,
}: {
  projectId: string;
  items: ScratchpadSummaryView[];
  asOf: Date;
  caption: string;
}) {
  return (
    <TableScroll caption={caption}>
      <thead>
        <tr>
          <th scope="col">Scratchpad</th>
          <th scope="col">Pinned</th>
          <th scope="col">Revision</th>
          <th scope="col">Last change</th>
        </tr>
      </thead>
      <tbody>
        {items.map((pad) => (
          <tr key={pad.id} data-testid="pad-row">
            <td>
              <Link href={scratchpadPath(projectId, pad.key)}>{pad.title}</Link>
              <div className="intent">
                <code>{pad.key}</code>
                {pad.purpose ? ` · ${pad.purpose}` : ""}
              </div>
            </td>
            <td>{pad.pinnedPosition === null ? "No" : `Position ${pad.pinnedPosition}`}</td>
            <td>{pad.revision}</td>
            <td>
              {pad.updatedBy && pad.updatedAt ? (
                <>
                  <AttributionText value={pad.updatedBy} />{" "}
                  <Timestamp date={pad.updatedAt} asOf={asOf} />
                </>
              ) : (
                <span className="muted">never</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </TableScroll>
  );
}

export function PadListView({
  data,
  cursors,
}: {
  data: ScratchpadListPage;
  cursors: CursorParams;
}) {
  const { project, asOf } = data;
  const pinned = [...data.open.items]
    .filter((pad) => pad.pinnedPosition !== null)
    .sort((a, b) => (a.pinnedPosition ?? 0) - (b.pinnedPosition ?? 0));
  const unpinned = data.open.items.filter((pad) => pad.pinnedPosition === null);
  return (
    <div data-testid="pad-list">
      <ProjectLivePage
        projectId={project.id}
        cursor={data.feedCursor}
        asOf={asOf}
        scope={{ kind: "scratchpads" }}
      />
      <ProjectHeading
        project={project}
        asOf={asOf}
        trail={[{ label: "Scratchpads" }]}
        title="Scratchpads"
      />
      <p className="project-lead">
        Shared pages agents and people write between Sessions. The built-ins are{" "}
        <Link href={threadsPath(project.id)}>Active threads</Link>,{" "}
        <Link href={projectPlanPath(project.id)}>Project plan</Link> and{" "}
        <Link href={backlogPath(project.id)}>Issues &amp; backlog</Link>. Create, pin and archive
        custom scratchpads with <code>hivemind pad</code>.
      </p>
      <section className="project-card" aria-labelledby="pads-pinned">
        <h2 id="pads-pinned">Pinned, in briefing order</h2>
        {pinned.length === 0 ? (
          <p>No pinned scratchpads.</p>
        ) : (
          <PadTable
            projectId={project.id}
            items={pinned}
            asOf={asOf}
            caption="Pinned scratchpads"
          />
        )}
      </section>
      <section className="project-card" aria-labelledby="pads-open">
        <h2 id="pads-open">Other scratchpads</h2>
        {unpinned.length === 0 ? (
          <p>
            {pinned.length === 0
              ? "No custom scratchpads yet. Create one with hivemind pad create <key> --title <title>."
              : "Every open scratchpad is pinned."}
          </p>
        ) : (
          <PadTable
            projectId={project.id}
            items={unpinned}
            asOf={asOf}
            caption="Unpinned scratchpads, by key"
          />
        )}
      </section>
      {(data.archived.items.length > 0 || cursors.archived !== undefined) && (
        <section className="project-card" aria-labelledby="pads-archived">
          <h2 id="pads-archived">Archived</h2>
          <PadTable
            projectId={project.id}
            items={data.archived.items}
            asOf={asOf}
            caption="Archived scratchpads, by key"
          />
          <Pager
            path={scratchpadsPath(project.id)}
            current={cursors}
            param="archived"
            nextCursor={data.archived.nextCursor}
            label="archived scratchpads"
          />
        </section>
      )}
    </div>
  );
}
