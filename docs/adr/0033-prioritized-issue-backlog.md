---
status: proposed
date: 2026-12-15
---

# Prioritized issue backlog

## Context

The MVP in [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) needs an agent to hand off a plan without starting implementation. [#58](https://github.com/CuriouslyCory/hive-mind/issues/58) fills the Issues & backlog view reserved by ADR-0032. A closed issue can still need verification, and a stale Session can leave partly finished work.

## Decision

- Each Project has an initially empty queue. Array order gives phase, entry and step priority. Dependencies are explicit, so moving a step cannot change what it requires. A step's identity is its Project, entry key and step key. A GitHub source has a lowercased owner/repository and positive issue number, a derived URL, observed state and check time. Local entries can acquire a source once. Refresh only changes observed metadata. Automatic reconciliation belongs to [#59](https://github.com/CuriouslyCory/hive-mind/issues/59).
- An entry owns a unique mapping to a Plan. Each step maps permanently to a distinct Task in that Plan. An existing Plan retains its text, status, Tasks and Task order. Only unclaimed todo Tasks can be adopted. Missing mappings create active Plans and append Tasks using the normal insertions and Events. Templates are copied on import. The default implementation step requires completed planning and a decision.
- Each change takes the ADR-0014 Project lock, rechecks access and optional Session ownership, and compares the expected revision. Save an immutable JSON snapshot and its attributed `backlog.changed` Event in the same transaction. A unique Project/revision pair orders snapshots. Replaying the same principal, Session, change and original revision returns the current revision without reapplying anything. A different stale write conflicts. Failed graph or mapping checks roll back generated records and Events.
- The snapshot holds only queue data and stable identifiers. Validate references against Project-scoped records under the lock. Plans and Tasks have no deletion path. A future deletion path must account for these references. Reads join the current snapshot to Tasks and effective claims at one database time. The previous Session and effective end time come from an expired claim or its latest release Event.
- Members and bound Project keys can maintain the queue. Keys need scratchpad, Plan, Task, Session and Event read permissions, plus scratchpad, Plan and Task writes for changes. The composite briefing also reads Scopes. The development tracker stays isolated (ADR-0031).
- Only a current Member acting as a User can record a decision or external verification through `resolve`, after prerequisites finish. The server stamps the User, revision and time alongside the supplied evidence URL. Verify them against that revision's Event, operation, entry and step. Free text and URL contents have no authority. A login identifies the User, including any agent using the same login. Give unattended agents Project keys when human approval must be separate.
- A User must explicitly review a replacement step specification. A gate cannot be removed this way. Once claimed, in progress, blocked, done, evidenced or approved, the step is protected from replacement while that condition holds. Add a follow-up step for new work.
- Claim, start and finish recheck dependencies and gates under the lock. Finishing a managed Task also requires an evidence link. The current holder still has to finish it under ADR-0014. Unmanaged Tasks keep their existing rules. GitHub state, focus, evidence, approval and claim expiry never advance Task status.

## Consequences

One revision makes conflicting edits visible across the entire queue. Full snapshots make history cheap to read and cost more storage per write. Bound the MVP to 32 phases, 16 templates, 16 steps per entry and 120 steps overall. The 384 KiB queue budget reserves room for the first result and unresolved gate on each step. Reads fit beside the other briefing sections. A larger queue will need pagination and a different storage budget.

The migration adds one table. Older readers can ignore the extra view fields and use the ADR-0015 fallback for unknown Events. An older server cannot enforce the added Task checks, so deploy the writers together before using gates.
