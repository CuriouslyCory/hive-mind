---
status: proposed
date: 2026-12-15
---

# Project access for GitHub collaborators

## Context

Organization membership (ADR-0007) cannot distinguish two Projects in one Organization. Invitations are disabled. A repository URL comes from a User and proves no ownership.

## Decision

- Keep Organization membership as the default. Only a Hive Mind Organization owner can change the policy on the Project overview. Sharing with GitHub accounts also requires the owner’s GitHub account to administer the repository. The owner can always turn sharing off, including during a GitHub outage.
- Use the Project’s github.com URL, independent of the backlog binding that other writers can edit (ADR-0035). Check repository admin permission, pin the repository ID and compare the collaborator IDs with the numeric GitHub account IDs from OAuth. Names are display labels. A null selection represents all collaborators, an empty selection represents owners only, and any other selection is intersected with the latest verified list.
- Request the additional OAuth scopes only through the owner’s explicit authorization. Use the encrypted account token on the server. Block the raw provider token routes for browser and CLI callers. Follow pagination only on the fixed GitHub API origin. Reject incomplete results.
- The coordination cron attempts up to 20 due policies per minute, oldest first. A check becomes due after three minutes. Grants expire ten minutes after verification, including when cron stops or GitHub is unavailable. No GitHub call holds a database transaction or sits on a dashboard read, Event poll or coordination write.
- Apply changes under the Project lock (ADR-0014). Check ownership and revision again before saving. A delayed refresh cannot replace a newer policy. The same database predicate covers Project discovery, direct access, live polls and the post-lock User check. Project keys retain the separate authorization in ADR-0013.

## Consequences

A collaborator can use one Project without joining its Organization. GitHub read-only collaborators included in a policy can write coordination data. A removed contributor loses access on refresh or expiry. A selected account that rejoins the repository becomes eligible again until the owner removes it from the selection. Restoring Organization access removes the policy and repository binding.

GitHub OAuth permissions are broader than the reads this feature makes. A GitHub App could narrow the permissions at the cost of a separate installation flow. The bounded sync supports up to 1,000 collaborators per repository. Deployments with more due Projects than cron can refresh within ten minutes may see grants expire. See [Project access](../dashboard.md#project-access).
