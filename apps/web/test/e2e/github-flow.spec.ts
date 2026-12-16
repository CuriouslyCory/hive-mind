import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { availableBacklogSchema } from "@hivemind/contract";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { cliRunner, failure, git, okData } from "./cli-runner";
import { E2E_BASE_URL, e2eDatabaseUrl } from "./e2e-env";
import { coordinationApi, personalOrganizationId, testUsers } from "./support";

const fixture = `#!/usr/bin/env node
const fs=require("node:fs");
const path=process.env.HOME;
const mode=fs.readFileSync(path+"/mode","utf8");
const query=process.argv.at(-1);
if (!query.startsWith("query=query ") || process.env.HIVEMIND_TOKEN || !process.env.GH_TOKEN) process.exit(1);
fs.appendFileSync(path+"/queries",query+"\\n");
const repository={id:"R_app",nameWithOwner:"example/app"};
const links=(...nodes)=>({nodes,pageInfo:{hasNextPage:false}});
const issue=(number,state="OPEN")=>({
  number,id:"I_"+number,state,title:"Issue "+number,body:"Never upload this prose",updatedAt:"2026-11-01T00:00:00Z",
  labels:number===3?links({name:"priority:high"}):links(),
  blockedBy:links(),
  closedByPullRequestsReferences:mode==="later" && number===1?links({repository:{id:"R_app"},number:5,state:"MERGED"}):links()
});
if(query.includes("issues(")){
  const next=query.includes('after:"page2"');
  if(next && mode==="fail"){
    console.error("rate limit "+process.env.GH_TOKEN);process.exit(1);
  }
  const nodes=mode==="later"?
    (query.includes("since:")?[issue(1,"CLOSED"),issue(2),issue(3)]:next?[issue(2)]:[issue(3)]):
    next?[issue(1)]:mode==="closed" || mode==="missing"?[issue(1)]:[issue(1),issue(2)];
  repository.issues={nodes,pageInfo:{hasNextPage:!next,endCursor:next?null:"page2"}};
}
if(query.includes("i2:issue"))repository.i2=mode==="missing"?null:issue(2,"CLOSED");
console.log(JSON.stringify({data:{repository}}));`;

test("a run repairs an interrupted GitHub scan without completing a merged issue's smoke test", async () => {
  const home = mkdtempSync(join(tmpdir(), "hivemind-github-"));
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
  try {
    const users = await testUsers(pool);
    const user = await users.saveUser(users.createUser());
    const { token } = await users.login({ userId: user.id });
    const api = await coordinationApi(users, user.id);
    const { id } = await api.createProject(await personalOrganizationId(pool, user.id), "GitHub");
    git(home, "init", "-q", "-b", "main");
    writeFileSync(join(home, ".hivemind.json"), JSON.stringify({ version: 1, projectId: id }));
    git(home, "add", ".hivemind.json");
    git(home, "commit", "-qm", "Bind");
    writeFileSync(join(home, "gh"), fixture, { mode: 0o700 });
    const mode = (value: string) => writeFileSync(join(home, "mode"), value);
    mode("initial");
    const runner = cliRunner(
      fileURLToPath(new URL("../../../cli/dist/hivemind", import.meta.url)),
      {
        NODE_ENV: "test",
        HOME: home,
        PATH: `${home}:${process.env.PATH}`,
        XDG_CONFIG_HOME: home,
        HIVEMIND_TOKEN: token,
        GH_TOKEN: "private-gh-token",
      },
    );
    const call = { cwd: home, server: E2E_BASE_URL };
    const run = (...args: string[]) => runner.run(["backlog", ...args, "--json"], call);
    const show = async () => availableBacklogSchema.parse(okData(await run("show")));
    const scan = (...args: string[]) => run("github", ...args);
    okData(await scan("--preview", "example/app", "--fields", "none"));
    const queries = readFileSync(join(home, "queries"), "utf8");
    for (const field of ["blockedBy", "labels", "closedByPullRequestsReferences"])
      expect(queries).not.toContain(field);
    expect((await show()).revision).toBe(0);
    okData(await scan("--import", "example/app"));
    const first = await show();
    expect(first.refresh?.actionable).toEqual(["gh-1", "gh-2"]);
    okData(
      await run(
        "apply",
        "--expected-revision",
        String(first.revision),
        "--change",
        JSON.stringify({
          op: "append",
          key: "gh-1",
          step: { key: "smoke", brief: "Smoke test", finish: "Link results" },
        }),
      ),
    );
    mode("closed");
    okData(await scan("--rescan"));
    const closed = await show();
    expect(closed.phases[0]?.entries[1]?.source?.state).toBe("closed");
    mode("missing");
    expect(failure(await scan("--rescan"), 1).message).toContain("inaccessible");
    expect((await show()).phases).toEqual(closed.phases);
    mode("fail");
    expect(failure(await scan("--rescan"), 1).message).toContain("rate-limited");
    const partial = await show();
    expect(partial.github?.cursor).toBe(first.github?.cursor);
    expect(partial.github?.lastSuccess).toBe(closed.github?.lastSuccess);
    expect(partial.phases).toEqual(closed.phases);
    mode("later");
    const { child, done } = runner.start(["hook", "--json"], call);
    child.stdin.end(
      JSON.stringify({
        event: "start",
        harness: "fixture",
        runId: "ordinary",
        sequence: 1,
        pid: process.pid,
      }),
    );
    expect(okData(await done)).toMatchObject({
      status: "active",
      degraded: null,
      briefing: { github: { partial: true, stale: true, error: "rate-limited" } },
    });
    await expect.poll(async () => (await show()).refresh?.stale, { timeout: 12000 }).toBe(false);
    const after = await show();
    expect(after.phases[0]?.entries.map((entry) => entry.key)).toEqual(["gh-3", "gh-1", "gh-2"]);
    expect(after.phases[0]?.entries[1]?.github?.pulls).toEqual([{ number: 5, state: "merged" }]);
    expect(after.phases[0]?.entries[1]?.steps.at(-1)).toMatchObject({
      key: "smoke",
      ready: true,
      status: "todo",
    });
    expect(after.phases[0]?.entries[2]?.source?.state).toBe("open");
    expect(after.github?.changes).toContainEqual({ key: "gh-2", reason: "reopened" });
    expect(readFileSync(join(home, "queries"), "utf8")).toContain(
      'since:"2026-10-31T23:59:59.000Z"',
    );
    const transcript = JSON.stringify(runner.transcript);
    for (const excluded of ["private-gh-token", "Never upload this prose"])
      expect(transcript).not.toContain(excluded);
  } finally {
    await pool.end();
    rmSync(home, { recursive: true, force: true });
  }
});
