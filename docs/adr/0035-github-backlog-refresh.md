---
status: proposed
date: 2026-12-15
---

# Read-only GitHub backlog refresh

## Context

[Issue #59](https://github.com/CuriouslyCory/hive-mind/issues/59) replaces manual backlog scans. GitHub owns issue and PR state. The Project owns the plan, priority policy and execution evidence under ADR-0033.

## Decision

- A User binds one github.com repository by name and node ID and selects the fields. A separate private machine setting keyed by server origin and Project records the same identity and fields. The heartbeat helper checks the run binding and principal. A Project configuration alone cannot cause a machine to read a private repository. The CLI uses local `gh` for read-only queries and projects a strict set of fields. The server trusts authorized backlog writers for observations, as it does for manual refresh.
- Keep lease, policy, successful cursor, changes and observations in the existing backlog snapshot. Start under the Project lock, release the lock for provider calls and commit the complete result at the start revision under the same lock. Require a matching unexpired scan ID and principal. A competing edit wins over stale results. Failure records a bounded error code. An expired lease reads as interrupted. No provider call sits on the Session reporting path.
- Read all open issues, overlap the saved source update time by one second for changed issues and explicitly fetch tracked numbers still missing. This catches closures, reopenings, PR changes and dependency updates even when the issue timestamp stays the same. Deduplicate node IDs, prefer the latest observation on ties and check number-to-ID continuity. Only a successful transaction advances the high-water mark. A full repair omits the incremental query.
- Rank only unpinned slots within their existing phases. Use open dependencies and review status, explicit order, label order and issue number. Require a User to review uncertain matches and changed content. Keep the external title separate from the original Plan text. Never mutate existing Tasks, claims, approvals or evidence in response to a scan.

## Consequences

A scan costs two backlog revisions, even when only freshness changes. Each revision has a `backlog.changed` Event. The snapshot and step limits of ADR-0033 still apply. A single bounded upload makes partial pagination safe and avoids a staging table. Repositories over the limits and identity changes require intervention. The compact start briefing can precede completion. See [the CLI guide](../cli.md#read-only-github-refresh) for fields, timing and recovery.
