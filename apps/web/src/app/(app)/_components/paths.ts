import type { Route } from "next";

export function projectPath(projectId: string): Route {
  return `/projects/${encodeURIComponent(projectId)}` as Route;
}

export function planPath(projectId: string, planKey: string): Route {
  return `${projectPath(projectId)}/plans/${encodeURIComponent(planKey)}` as Route;
}

export function sessionPath(projectId: string, sessionId: string): Route {
  return `${projectPath(projectId)}/sessions/${encodeURIComponent(sessionId)}` as Route;
}

export function adrListPath(projectId: string): Route {
  return `${projectPath(projectId)}/adrs` as Route;
}

export function adrPath(projectId: string, number: number): Route {
  return `${adrListPath(projectId)}/${encodeURIComponent(String(number))}` as Route;
}

export function threadsPath(projectId: string): Route {
  return `${projectPath(projectId)}/threads` as Route;
}

export function backlogPath(projectId: string): Route {
  return `${projectPath(projectId)}/backlog` as Route;
}

export function projectPlanPath(projectId: string): Route {
  return `${projectPath(projectId)}/plan` as Route;
}

export function scratchpadsPath(projectId: string): Route {
  return `${projectPath(projectId)}/pads` as Route;
}

export function scratchpadPath(projectId: string, key: string): Route {
  return `${scratchpadsPath(projectId)}/${encodeURIComponent(key)}` as Route;
}

export type CursorParams = Record<string, string | undefined>;

export function withParams(path: Route, params: CursorParams): Route {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.set(name, value);
  }
  const search = query.toString();
  return (search ? `${path}?${search}` : path) as Route;
}
