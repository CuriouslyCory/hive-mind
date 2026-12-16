"use client";

import { useState, useTransition } from "react";
import { Button } from "../../../design-system/button";
import { authClient } from "../../../lib/auth-client";
import type { AccessSettings } from "../../../server/dashboard/project-access";
import { loadCollaboratorsAction, saveAccessAction } from "../projects/[projectId]/actions";

const labels = {
  organization: "Hive Mind organization members",
  all: "All GitHub collaborators",
  selected: "Selected GitHub collaborators",
};

export function ProjectAccessForm({
  projectId,
  settings,
  asOf,
}: {
  projectId: string;
  settings: AccessSettings;
  asOf: Date;
}) {
  const [message, setMessage] = useState("");
  const expired =
    settings.expiresAt &&
    settings.expiresAt <= asOf &&
    (settings.mode === "all" || settings.selected.length > 0);
  return (
    <details className="project-card project-access" id="project-access">
      <summary>
        Project access ·{" "}
        {settings.mode === "selected" && !settings.selected.length
          ? "Owners only"
          : labels[settings.mode]}
        {expired && " · Verification expired"}
      </summary>
      <AccessEditor
        key={settings.revision ?? "organization"}
        settings={settings}
        projectId={projectId}
        report={setMessage}
      />
      <p role="status">{message}</p>
    </details>
  );
}

function AccessEditor({
  projectId,
  settings,
  report,
}: {
  projectId: string;
  settings: AccessSettings;
  report: (message: string) => void;
}) {
  const [mode, setMode] = useState(settings.mode);
  const [loaded, setLoaded] = useState<AccessSettings["selected"] | null>(null);
  const people = loaded ?? settings.selected;
  const [ids, setIds] = useState(settings.selected.map((person) => person.id));
  const [pending, start] = useTransition();
  function run(action: () => Promise<void>) {
    report("");
    start(async () => {
      try {
        await action();
      } catch {
        report("Could not confirm the change. Reload and try again.");
      }
    });
  }
  async function load() {
    const result = await loadCollaboratorsAction(projectId);
    if (!result.ok) return report(result.message);
    setLoaded(result.collaborators);
    setIds(ids.filter((id) => result.collaborators.some((person) => person.id === id)));
    report(`Found ${result.collaborators.length} collaborators.`);
  }
  async function connect() {
    const { error } = await authClient.signIn.social({
      provider: "github",
      scopes: ["repo", "read:org"],
      callbackURL: `/projects/${projectId}#project-access`,
    });
    if (error) report("Could not start GitHub authorization.");
  }
  async function save() {
    const result = await saveAccessAction({
      projectId,
      revision: settings.revision,
      mode,
      selectedIds: ids,
    });
    report(result.message);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        run(save);
      }}
    >
      <p>
        Anyone you include can read and edit Project data. Hive Mind organization owners always have
        access. Project keys are managed separately.
      </p>
      <fieldset disabled={pending}>
        <legend>Who can access this Project?</legend>
        {(["organization", "all", "selected"] as const).map((value) => (
          <label key={value}>
            <input
              type="radio"
              name="access"
              value={value}
              checked={mode === value}
              onChange={() => {
                setMode(value);
                report("");
              }}
              disabled={value === "all" && !settings.repository}
            />
            {labels[value]}
          </label>
        ))}
        {mode !== "organization" &&
          (settings.repository ? (
            <>
              <p>
                GitHub sharing requires admin access to <strong>{settings.repository}</strong>.
                GitHub requests full repository access and organization read access. Hive Mind reads
                repository details and collaborators. Access expires after 10 minutes without
                verification.
              </p>
              <Button size="sm" onClick={() => run(connect)}>
                Authorize GitHub
              </Button>
              {mode === "selected" && (
                <Button size="sm" onClick={() => run(load)}>
                  Load collaborators
                </Button>
              )}
            </>
          ) : (
            <p>
              This Project has no supported GitHub repository URL. You can restrict access to
              owners.
            </p>
          ))}
        {mode === "selected" && (
          <>
            <p>Choose contributors by GitHub username. Leave everyone unchecked for owners only.</p>
            {people.length > 0 && (
              <div className="access-people">
                {people.map((person) => (
                  <label key={person.id}>
                    <input
                      type="checkbox"
                      checked={ids.includes(person.id)}
                      onChange={(event) =>
                        setIds(
                          event.target.checked
                            ? [...ids, person.id]
                            : ids.filter((id) => id !== person.id),
                        )
                      }
                    />
                    @{person.login}
                    {!loaded &&
                      settings.inactiveIds.includes(person.id) &&
                      " (no longer a collaborator)"}
                  </label>
                ))}
              </div>
            )}
          </>
        )}
        <Button type="submit" variant="primary" size="sm">
          {pending ? "Working…" : "Save access"}
        </Button>
      </fieldset>
    </form>
  );
}
