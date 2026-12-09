---
status: accepted
date: 2026-12-08
---

# No code comments, enforced by a ratchet

## Context

Before this change the repository held about 6,000 comments (about 10,000 lines, a tenth of all source lines) in TypeScript, CSS, YAML and shell. Most paraphrased the code next to them. Others recorded a decision that only a reader of that one file would find, or excused a workaround so that agents copied it into new code instead of fixing it. Agents write most of this code and read comments as instructions, so a stale or excusing comment spreads. [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue; no milestone issue covers this change.

## Decision

- **Comments are banned** in every tracked `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.css`, `.yml`, `.yaml` and `.sh` file. Markdown, JSON, SQL migrations (generated, and never edited once applied), `.env.example` and ignore files are out of scope.
- **Directives are not comments.** `biome-ignore`, `@ts-expect-error` and the other `@ts-` pragmas, triple-slash references, `@vitest-environment`, `@jsxImportSource`, webpack magic comments, `__PURE__` annotations, `shellcheck` and `yaml-language-server` lines stay, as does the `# vX.Y.Z` tag after a GitHub Action pinned to a commit SHA, which names the version the SHA is and is read by update tooling. A shebang is not a comment.
- **Where the knowledge goes instead:**
  - what code does: names, types and tests;
  - why it is that way: an ADR in `docs/adr/` (or a file under `docs/` for operating instructions);
  - a workaround or known gap: a GitHub issue, and the code fixed rather than explained.
- **A ratchet, not a big bang.** `@hivemind/comment-lint` (`packages/comment-lint`) parses each file (Babel's parser for scripts, small scanners for CSS, YAML and shell) and counts its non-directive comments. `packages/comment-lint/baseline.json` caps each file's count. `pnpm lint` runs `pnpm lint:comments check`, which fails when a file has more comments than its cap (so a new file may have none) and also when it has fewer, so that `pnpm lint:comments update` writes the lower cap into the same PR. `update` refuses to raise a cap without `--allow-increase`, which a reviewer sees in the baseline diff.
- **Repeatable clean-up.** The `/delete-comment` skill (`.agents/skills/delete-comment`; `.claude/skills` links to `.agents/skills`) sorts each remaining comment into tautology, stale, excuse or decision record; deletes it with `pnpm lint:comments strip`; files an issue for each excuse; and moves each decision record into an ADR.
- **First pass.** The PR that adds this ADR applies the skill to the whole repository and leaves the baseline empty. Its decision records are ADR-0021 to ADR-0031, one per area, and its excuses are issues [#38](https://github.com/CuriouslyCory/hive-mind/issues/38) to [#48](https://github.com/CuriouslyCory/hive-mind/issues/48).

## Consequences

- Editors no longer show JSDoc summaries on hover. Exported names and types carry that meaning instead.
- Decisions are read in `docs/adr/` rather than next to the code, so a change to an area starts with its ADRs (as `docs/agents/domain.md` already asks), and an ADR names the file and symbol it constrains.
- The check runs on every file in `git ls-files`, so it costs a parse of the repository (under two seconds) per `pnpm lint`.
- Biome stays the only formatter and linter for style (ADR-0008); the ratchet is a separate script because no Biome rule reports comments, and a GritQL plugin cannot hold per-file caps.

## Alternatives considered

- **Delete every comment with no lint rule:** comments return with the next agent-written change.
- **A flat ban with no baseline:** the first PR would have to finish every file at once, and a later clean-up that misses one file would block every other PR.
- **ESLint's comment rules:** a second linter for one rule, and none of its rules ratchets per file.
