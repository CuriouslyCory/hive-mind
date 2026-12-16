---
"@hivemind/cli": minor
---

Record Claude Code Sessions automatically. `hivemind harness install claude-code` adds hooks to `.claude/settings.json` without changing other settings. `hivemind harness doctor claude-code` checks the settings files, and agents' Bash commands receive `HIVEMIND_SESSION` for their Session. A failed callback now shows a `systemMessage` in Codex and Claude Code.
