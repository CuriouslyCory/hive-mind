---
"@hivemind/cli": minor
---

Add scratchpads. `hivemind briefing` shows a Project's plan, live work and pinned scratchpads in one read. `hivemind pad list|show|create|edit|note|history|pin|unpin|archive` manage scratchpads: the built-ins `active-threads`, `project-plan` and `issues-backlog`, and custom ones with a fixed key, an editable title, purpose, markdown body and links, and an append-only stream of notes. `pad edit` and `pad archive` require `--expected-revision`; a stale one fails with `CONFLICT` (exit 2) and names the current revision. `pad create` and `pad note --message` accept `--id` to retry a create whose answer was lost. Links are space-separated in `--links`: `plan:PLAN-3`, `task:<id>`, `session:<id>`, or an http(s) URL. Every command takes `--json`.
