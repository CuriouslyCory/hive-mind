import "../../_components/project.css";
import { LiveStatus } from "../../../../components/dashboard/live-status";
import {
  ProjectLiveContent,
  ProjectLiveUpdates,
} from "../../../../components/dashboard/project-live-updates";

export default function ProjectLayout({ children }: LayoutProps<"/projects/[projectId]">) {
  return (
    <ProjectLiveUpdates>
      <div className="hm-project">
        <LiveStatus />
        <ProjectLiveContent>{children}</ProjectLiveContent>
      </div>
    </ProjectLiveUpdates>
  );
}
