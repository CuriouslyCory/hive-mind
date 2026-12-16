# hive-mind

hive-mind gives coding agents that work on the same codebase from different machines a shared, live view of project state: what is planned, who is working on what, what has been decided, and what happened recently. Agents use it through the `hivemind` CLI and agent skills; people watch it through a web dashboard.

## Language

### Agent work

**Project**:
A codebase that agents coordinate on, owned by one Organization and identified within it by a slug. A repository is bound to one Project.
_Avoid_: repo, workspace, Vercel project, Neon project

**Plan**:
A unit of intended work in a Project, with a markdown body, a status (`draft`, `active`, `paused`, `done` or `abandoned`), a log, and an ordered list of Tasks. Identified by a Project-local key such as `PLAN-3`, or by its UUID.
_Avoid_: epic, ticket, issue (GitHub issues are a different thing)

**Task**:
One step of a Plan, with a status (`todo`, `in_progress`, `blocked` or `done`). A Session must hold the Task's claim to start, block or finish it.
_Avoid_: subtask, todo item

**Session**:
One agent run, recorded from start to end: which agent, owned by which User or Project key, on which machine, git branch and commit, with its intent, heartbeats and end summary. Sessions are the central concept of hive-mind: every agent run leaves one as its record. A Session can attach to a Plan and Task as its current focus; attaching is not claiming. See ADR-0014.
_Avoid_: agent session, run, login session

**Claim**:
A Session's exclusive hold on a Task, with a lease that expires 5 minutes after it was last renewed. A Session can hold several claims. `--steal` moves a live claim to another Session and is recorded in the Events of both Sessions.
_Avoid_: lock, assignment

**Heartbeat**:
A Session's periodic report that it is still running (recommended every 60 seconds). It renews the Session's unexpired claims and records touched Scopes.
_Avoid_: ping, keepalive

**Stale** / **abandoned**:
A Session is stale once 5 minutes have passed since its last heartbeat, and abandoned once 30 minutes have. Both are computed from database time when read, whether or not the sweep has stored them. A stale Session loses its expired claims and can resume by heartbeating; an abandoned one cannot resume. A Session that ends normally is ended, not abandoned.
_Avoid_: dead, timed out, idle (`idle` is a live Session status)

**Scope**:
A repository path area a Session reports: either declared (a restricted glob of where it intends to work) or touched (an exact path its working tree changed). Overlapping Scopes of live Sessions produce warnings, never blocks.
_Avoid_: OAuth scope, area, lock

**Event**:
An immutable record of one change in a Project, written in the same transaction as the change, attributed to a User, a Project key or the system. Events are the Project's activity feed; a Plan's log entries and recorded decisions (one line of plain text each) are Events.
_Avoid_: activity, audit log entry, log line

**Scratchpad**:
A named, shared page of a Project that agents and people read and write between Sessions. Every Project has three built-in scratchpads, `active-threads`, `project-plan` and `issues-backlog`, with no setup. A custom scratchpad has a fixed key (never reused, even after archiving), a title that can change, a purpose, a markdown body, links to Plans, Tasks, Sessions or URLs, and an append-only stream of notes. Its body is replaced only at an expected revision. See ADR-0032.
_Avoid_: pad (except as the CLI command), wiki page, doc, notebook, memory

**Note**:
One attributed markdown entry appended to a scratchpad. Notes are never edited or removed, and concurrent notes are all kept.
_Avoid_: comment, log entry (a Plan's log entries are Events)

**Revision**:
A scratchpad's version number, raised by each edit and by archiving; every revision's full content is kept. Pinning does not raise it.
_Avoid_: version, commit

**Project plan**:
The built-in scratchpad `project-plan`: the team's editable overview of goals and priorities, read together with the Project's current Plans, blocked Tasks and recent decisions. The overview is written by people and agents; the rest is derived when read and never stored in it.
_Avoid_: roadmap, Plan (a Plan is one unit of work)

**Active threads**:
The built-in scratchpad `active-threads`: the live Sessions with their focus, claims, last heartbeat and Scopes, and recent handoffs (Sessions that ended or were abandoned), derived when read. It has no content of its own.
_Avoid_: dashboard, status (that is `hivemind status`)

**Issues & backlog**:
The built-in scratchpad `issues-backlog` shows a Project's shared queue in phase, entry and step order. Each entry records why it has priority, links one Plan and can track a GitHub issue. A local entry needs no GitHub link. External state and freshness are observations, separate from Task progress. A Project can opt into read-only GitHub refresh for one repository. A scan updates external observations and ranks unpinned issues. A merge, deployment, verification and Task completion are separate facts. See ADR-0033 and ADR-0035.

**Backlog step**:
A brief and finish criteria for one Task, identified by a stable `entry/step` key within the Project. It can declare expected Scopes, prerequisite steps, a gate and evidence links. Templates supply initial steps. By default, planning comes first and implementation waits for approval.

**Recommendation and pickup**:
A recommendation ranks ready backlog steps alongside live work without reserving them. Pickup claims and starts one exact step or the best eligible one for an owned live Session, attaches focus and declares expected Scopes. See ADR-0034.

**Gate**:
A required decision or external verification. A User resolves it with an explicit backlog change and evidence link. The revision and Event identify who resolved it and when. Only a Task's claim holder can finish the Task.

**Briefing**:
One read of a Project's plan, its active threads, its backlog and its pinned scratchpads, as of one moment (`hivemind briefing`).
_Avoid_: brief (`hivemind status --brief` is something else), summary

### Identity and access

**User**:
A person who signs in to hive-mind with GitHub. An agent that uses the User's CLI login acts as that User, and its Sessions belong to the User. A Session started with a Project key belongs to the key, not to any User (ADR-0014).
_Avoid_: account (better-auth's `account` table holds the linked GitHub credentials), GitHub user

**Login session**:
A User's signed-in state in the web app or the CLI: one row of better-auth's `session` table. It carries the User's active Organization. It has nothing to do with a Session.
_Avoid_: session (bare), auth session

**Device login**:
How the CLI gets a login session: the CLI shows a code, and the User approves it in the web app.
_Avoid_: device auth, CLI token

**Organization**:
A hive-mind organization: the group that Projects belong to and that has Members. A User's first sign-in creates a personal organization with that User as `owner`.
_Avoid_: GitHub org (a different thing), team, workspace

**Member**:
A User's membership in an Organization, with a role such as `owner`. A User can be a Member of more than one Organization.
_Avoid_: collaborator, seat

**Project key**:
A credential that an Organization issues for one of its Projects, for CI and headless agents. It acts as itself, never as a User, and only on that Project. It can own Sessions; they stay in the record after the key is revoked.
_Avoid_: API token, service account, API key (bare)

### Decisions

**ADR**:
An architecture decision record: one numbered decision with a status (`proposed`, `accepted`, `superseded` or `deprecated`), stored in the Project's repository as `docs/adr/NNNN-slug.md` and cited as `ADR-NNNN`. The repo file is the source of truth; hive-mind keeps a read-only copy made by ADR sync and never edits the repository. An ADR can supersede earlier ADRs.
_Avoid_: decision doc, design doc, RFC, draft ADR (`draft` is a Plan status)

**ADR reservation**:
A number hive-mind has handed out for one new ADR in a Project, with the title it was reserved for (`hivemind adr new`). A number is never handed out twice, so a reservation whose ADR is never merged leaves a gap. A reservation has no status; it becomes an ADR when ADR sync finds its file. See ADR-0017.
_Avoid_: claim (a Session's hold on a Task), lock, allocation, pending ADR

**ADR sync**:
Copying a repository's ADR files, as of one commit, into hive-mind with `hivemind adr sync`, usually from the default branch. hive-mind records the commit it read; its copy is only as current as the last sync. See ADR-0017.
_Avoid_: import, publish, push, index (M5's search index), collection (a Session's upload of touched paths)

## Naming rules

A bare word means the domain concept. Infrastructure meanings of the same word always get a qualifier:

- "login session" (identifiers like `loginSession`), not Session.
- "hive-mind organization" whenever GitHub orgs are also mentioned.
- "Vercel project" or "Neon project", not Project.
- "database branch" for a Neon branch; a bare "branch" is a git branch.
- "OAuth scope", not Scope.
- "API key" only for better-auth's `apikey` record that backs a Project key; say Project key for the concept.

One exception is forced by better-auth, which owns the `session` table name: that table holds login sessions, so the table for Sessions is `agent_session` (`agentSession` in code). Outside table and column names, write Session.

In prose the product is "hive-mind". The exception is the brand name **HiveMind**, the wordmark, which the public pages (the landing page and sign-in) and the brand assets use. `hivemind` appears only in identifiers (the CLI binary, `@hivemind/*` packages, `.hivemind.json`).

Server environment variables never use the `HIVEMIND_` prefix; it is reserved for the CLI.
