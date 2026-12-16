---
status: proposed
date: 2026-12-15
---

# Recommend parallel work and pick up a step

## Context

Several Sessions can read the same queue before any of them claims work. [Issue #60](https://github.com/CuriouslyCory/hive-mind/issues/60) needs both a read-only answer and a separate operation that wins a claim, including after a previous holder disappeared.

## Decision

A recommendation reads the [ADR-0033](0033-prioritized-issue-backlog.md) queue and live coordination state at one database time in a read-only snapshot. A step needs an active Plan, an unfinished and unblocked Task, completed prerequisites, any required User resolution and no usable claim. An unfinished handoff can resume. Earlier steps take priority within an entry. Only explicit dependencies constrain execution, so moving a step cannot create a cycle or bypass a gate.

Choose one to three steps greedily. Compare expected Scopes to declared and touched Scopes of live Sessions and to each earlier pick. For pickup, exclude the requesting Session from comparison. Prefer a complete check with no match, then a partial check with no known match, then missing expected Scopes, then a known overlap. Report the first match with its witness. Limit the check to 50 Sessions ordered by UUID and the existing Scope matcher budgets. Report incomplete collections, missing patterns, truncation and exhausted comparisons. Overlap stays advisory under [ADR-0014](0014-coordination-ownership-locking-and-lifecycle.md).

Within each group prefer local or fresh observations, then stale observations. At equal freshness prefer local or open issues to closed ones. A GitHub observation at least 24 hours old or dated in the future is stale. These are ranking signals. Closure alone cannot tell us whether verification is finished. Break ties in configured phase, entry and step order. This avoids network calls under the lock. Shared prose never determines eligibility.

Pickup requires a live Session owned by the caller. Take the Project lock, recheck access and select again using database time. An explicit target either wins that exact step or fails. Use the same conditional claim and start as the Task routes, attach focus and add missing expected Scopes. Keep earlier declarations. Scope capacity failure rolls everything back. Never steal automatically. Project keys need the backlog read permissions plus Scope read, and pickup adds Task, Session and Scope write.

The request UUID names a `backlog.pickup` Event in the same transaction as the usual coordination Events. Use ADR-0014 creation replay with the caller, Session and optional target. Record an empty outcome too, so a retry after the queue changes cannot unexpectedly take work. Return an updated brief for the original live claim only. A lost claim, blocked Task or inactive Plan conflicts. A retry never refocuses a Session, renews a lease or writes another Event.

Managed Tasks must now be in progress before completion, in addition to the existing current-holder, prerequisite, gate and evidence checks. To resume a blocked Task deliberately, claim it if necessary and use Task start after addressing the blocker. Paused Plans keep ADR-0014 holder rules. Release, Session end and expiry preserve progress. Unmanaged Tasks keep all existing transitions.

## Consequences

A recommendation can go out of date immediately. Clients must wait for a successful pickup before beginning assigned work. The brief includes the previous holder's intent and final Session summary when available, plus direct prerequisite evidence. A summary can cover other work in the same Session. No new table or migration is required. Older Event readers use the [ADR-0015](0015-event-read-compatibility.md) fallback.
