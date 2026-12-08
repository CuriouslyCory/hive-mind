---
status: accepted
date: 2026-12-08
---

# CLI implementation decisions

## Context

The `hivemind` CLI's smaller implementation decisions (how it builds, packs, installs, parses, prints, talks to the API and touches local files) were recorded as code comments next to the code until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. It extends ADR-0012 (binaries and releases), ADR-0013 (CLI auth), ADR-0009 (contract, error codes and `--json` envelope), ADR-0014 (touched paths) and ADR-0017 (ADR sync). [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue.

## Decision

### Build (`apps/cli/scripts/build.ts`, `apps/cli/src/build-info.ts`, `.github/workflows/cli-native.yml`)

- `build.ts` takes the commit embedded in `--version` only from `--commit` or `HIVEMIND_BUILD_COMMIT` (else `unknown`) and never reads git, so a Turborepo cache hit can never replay a binary stamped with a stale commit. `cli-native.yml` passes `github.sha` as `--commit` and the commit's timestamp as `release-assets.ts archive --mtime`, so a rebuild of the same commit gives the same archive bytes.
- `build.ts` runs on Node (`pnpm build`), not Bun. Bun's install script is disabled (`pnpm-workspace.yaml`), so the script resolves the lockfile-pinned `@oven/bun-*` binary itself, both to run `bun build` and as the executable base for the target, and nothing is downloaded at build time.
- `resolveFromBun` resolves the `@oven/bun-*` packages relative to the installed `bun` package, because they are optional dependencies of `bun` and pnpm's isolated layout links them next to it in the store, not under `apps/cli`.
- A host builds only its own target, because pnpm installs only the host's optional platform packages (ADR-0012). `planBuild` calls `assertTargetInstalled` before building, which names the missing runtime or Keychain addon package; a missing Darwin addon would otherwise surface only as an unresolved `require` deep in Bun's output.
- `planBuild` passes every build-time constant to `bun build --define` as a `JSON.stringify`-ed literal, because `--define` substitutes its value as a JavaScript expression, not as a string.
- `build-info.ts` reads `HIVEMIND_BUILD_VERSION`, `HIVEMIND_BUILD_COMMIT`, `HIVEMIND_BUILD_TARGET` and `HIVEMIND_DEFAULT_ORIGIN` through `typeof` guards. A compiled binary has them replaced with literals and never reads them from the environment or the working directory; under Vitest on Node they are undeclared and the guards fall back to dev values.
- `signAdHoc` re-signs both Darwin binaries ad hoc and verifies them with `codesign --verify --strict`. `bun build --compile` writes into Oven's Developer ID-signed base executable and, as of Bun 1.4.4, re-signs only arm64 output; an x86_64 binary keeps the now-invalid signature, which `codesign --verify` rejects. Keychain access lists bind to the signature, so both targets are signed the same way. This adds the reason to ADR-0012's "No code signing yet" bullet.

### Release archives (`apps/cli/scripts/release-assets.ts`)

- `tarGz` is an in-process ustar writer instead of the system `tar`, so archives built on GNU (Linux) and BSD (macOS) runners have the same layout and a rebuild of an unchanged binary yields the same bytes. The release's compare-never-overwrite reruns (`.github/workflows/release.yml`) depend on that.
- `inspectBinary` rejects a binary that bundles the generic napi-rs loader, because that loader honors `NAPI_RS_NATIVE_LIBRARY_PATH` and so allows an arbitrary `dlopen` chosen through the environment. When given the Keychain addon it requires the binary to embed it byte for byte.
- `inspectBinary` requires an `LC_CODE_SIGNATURE` load command in Darwin binaries, because Apple silicon refuses to run unsigned code. Signature validity is checked with `codesign` in `apps/cli/scripts/smoke.ts`, not here.

### npm launcher (`apps/cli/npm/bin/hivemind.js`)

- The launcher is plain JavaScript with no dependencies and no build step, so it runs on any supported Node. `apps/cli/scripts/npm-packages.ts` copies it into the launcher package. It runs the binary from the optional `<name>-<os>-<arch>` package with the same arguments and stdio.
- The launcher forwards SIGINT, SIGTERM and SIGHUP to the binary, so a signal sent to the launcher alone (a supervisor's `kill <pid>`) reaches it. A terminal's Ctrl-C reaches both processes, so the binary sees the signal twice; `apps/cli/src/interrupt.ts` treats a repeat within `REPEAT_WINDOW_MS` as one interruption (`docs/cli.md`, "Exit codes"), which keeps it a clean cancel.
- When the binary dies from a signal, the launcher sets `process.exitCode` to 128 plus the signal number and then re-raises the same signal on itself, so the caller sees the signal, and the shell convention still holds if the signal does not terminate the launcher.

### Installer (`scripts/install.sh`)

- On macOS x64 the script checks `sysctl.proc_translated` and installs the arm64 build when it is 1, because a shell under Rosetta reports `x86_64` on Apple silicon and would otherwise get the translated x64 binary.
- Without a pinned version, the script follows `<releases>/latest`, which GitHub redirects to `/releases/tag/v<version>`, and reads the version from the effective URL, so it needs no GitHub API call. A `file://` mirror has no such redirect, so it requires a pinned version.
- Exactly one `SHA256SUMS` line must name the asset, in sha256sum format (`<hex>  <name>`, or `*<name>`). A repeated entry is refused: the two matches join with a newline, which falls outside `[0-9a-f]`, so an ambiguous checksum file never installs.
- The script lists the archive before extracting it and refuses it unless it holds exactly one entry, the regular file `hivemind`, so extraction cannot write anywhere else.
- The new binary is staged next to the target in the install directory, not in `$TMPDIR`: the final `mv` stays on one filesystem and is atomic, and the version check runs where the binary must run anyway, since hardened hosts often mount `/tmp` noexec.
- The staged binary's `--version` runs before anything is replaced. Exit status 126 means the shell cannot execute it (permission denied, a noexec mount, or a wrong format), and the error suggests another `--install-dir`; any other failure or a mismatched version also aborts with the old binary untouched.

### Command shell (`apps/cli/src/cli.ts`, `apps/cli/src/command.ts`, `apps/cli/src/index.ts`)

- `cli.ts` parses arguments with `node:util` `parseArgs` behind a small dispatcher: built into Node and Bun, so nothing extra is bundled and startup stays fast. The leading non-option words select the command, then the rest is parsed strictly against the global flags and that command's options.
- Errors never echo user-supplied argument text unless it looks like a command or option name, because a mistyped command line can contain a token.
- A command (`CommandDefinition` in `command.ts`) returns its `--json` `data` and human lines from `run`, or throws a `CliError`, and never writes to stdout itself. The shell owns parsing, `--help`, output mode, escaping, redaction and exit codes, so every command's output is enveloped and sanitized the same way.
- `cli.ts` imports `./client.ts` lazily inside `api()` and `originFetch()`, so `--help`, `--version` and local-only commands do not pay for loading the oRPC client.
- `readStdin` is used only for an explicit `-` argument; a command never reads stdin otherwise, so a non-TTY run with an open stdin never waits.
- `readStream` races each read against the command's abort signal and rejects with `CANCELLED`, so `-` on a terminal or a stalled pipe can still be interrupted. It stops once input exceeds `maxBytes` (returning null), and when it stops early it closes the stdin iterator, because a writer that keeps the pipe open would otherwise keep the process alive after the error.
- `index.ts` exits with the current exit code on `EPIPE` from stdout or stderr, because a closed pipe (`hivemind ... | head -1`) is normal use, not an error worth a stack trace.
- With `HIVEMIND_DEBUG=1`, an unexpected error's stack is redacted and then escaped line by line with `escapeTerminal`, so it keeps its shape but a message from a server cannot drive the terminal.

### Output, redaction and error codes (`apps/cli/src/output.ts`, `apps/cli/src/redact.ts`, `apps/cli/src/errors.ts`, `packages/contract/src`)

- `CommandResult.human` lines are printed through `escapeTerminal`, which escapes newlines along with every other control character. A human output line is one line, so a server or repository string cannot forge an extra line, and commands may interpolate such strings directly.
- `packages/db/src/scope.ts` `displayScopeValue` escapes backslash, C0/C1 controls, DEL, lone surrogates and the bidirectional and line-separator format characters before a Scope value is printed, because those can reorder or split displayed text. The escaping is unambiguous, so two different values never display the same.
- `redact` applies to every diagnostic path (errors, warnings, progress, debug stacks) in two layers: the exact value of every credential the process resolved (`HIVEMIND_TOKEN` or a stored login), registered with `registerSecret` as soon as it is read, and `Authorization:` and `Bearer` shapes for tokens the process never registered, such as one a server quotes back. Success data is not redacted, because `key create` must print the one-time Project key, which is never registered.
- `registerSecret` ignores values shorter than `MIN_SECRET_LENGTH` (8), because shorter values would redact ordinary words; real tokens are 32 or more characters.
- `redact` replaces registered secrets longest first, so a secret that contains another is replaced whole.
- CLI-only codes in `CLI_ERROR_CODES` all exit 1. A local failure that belongs to another exit category reuses the API code instead: "not logged in" is `UNAUTHORIZED` (exit 3) and an `init` binding conflict is `CONFLICT` (exit 2). Scripts can therefore always derive the exit code as `exitCodeForErrorCode(envelope.error.code)`.
- `API_ERRORS` gives `FORBIDDEN` the same exit 3 as `UNAUTHORIZED`, because either way the caller's credential cannot do the operation and a script reacts the same way (use another identity or ask an owner).
- `OUTPUT_SCHEMA_VERSION` versions the `--json` envelope, which scripts and agents parse: removing or retyping a field needs a new `schemaVersion`, adding a field to `data` does not. Progress and device-login instructions go to stderr, never into the envelope.

### API client (`apps/cli/src/client.ts`)

- `fromOrpcError` maps an error without a contract code (a proxy or platform error page) to the contract code with the same HTTP status, so the exit category still follows the status: a 401 is exit 3 whoever sent it.
- `createOriginFetch` applies one timeout and abort mapping to both sending the request and reading the body, so a server that stalls mid-body fails with the same `TIMEOUT` or `CANCELLED` as one that never answers.
- A network failure while reading the body of a non-GET request carries the "may still have completed" hint, because once headers arrived the server has seen the request.
- Request bodies are buffered into an `ArrayBuffer` rather than streamed. They are small JSON (16 KiB, 256 KiB for ADR uploads), and buffering avoids streaming-body (duplex) differences between Node and Bun.
- A redirect answer is reported with only the `Location` origin, never the full URL, because a redirect URL can carry its own tokens.
- `createOriginFetch` reads the whole size-capped body (`readCapped`) inside its guarded section and returns an in-memory `Response`. If oRPC or the device flow read the body themselves, they would see a raw `TimeoutError` or `AbortError` and report it as an unreadable response or a bug.
- The rebuilt `Response` drops `content-encoding` and `content-length`, because fetch has already decoded the body and those headers no longer describe it.

### Credentials and local files (`apps/cli/src/credentials/index.ts`, `apps/cli/src/browser.ts`, `apps/cli/src/fs-safe.ts`, `apps/cli/src/adr-files.ts`)

- `isInteractive` requires stdin and stderr to be TTYs and ignores stdout, so `hivemind whoami --json | jq` still counts as a person at a terminal, while agents and CI, which use pipes on all three, do not.
- `openBrowser` accepts only http(s) URLs, passes the URL as one argv element to `open` or `xdg-open` (never through a shell), discards the opener's output and resolves false on any failure, so `login` falls back to the printed URL. It is never used without a TTY.
- `ensurePrivateDir` refuses a symlinked or foreign-owned directory, tightens the user's own directory to 0700, and refuses a parent that is world-writable without the sticky bit, because whoever controls or can swap the directory controls where tokens are written. A group-writable parent is allowed: under umask 002 (user private groups, the Ubuntu default) `~/.config` is group-writable and the group is the user's own.
- `ensurePrivateDir` creates missing parents with mode 0755, so even under umask 000 they pass its own world-writable check; existing parents keep their mode.
- `readFileNoFollow` opens with `O_NOFOLLOW | O_NONBLOCK`, runs the regular-file, owner and mode checks on the opened descriptor, and reads at most `maxBytes + 1` bytes, so a symlink or FIFO cannot redirect or hang the read and the file cannot be swapped between check and read. It treats both `ELOOP` and `EMLINK` as a symlink refusal, because macOS can report either for `O_NOFOLLOW`.
- `writeTemp` creates a temporary file with flag `wx` and the final mode at creation, so it never follows or reuses an existing path and a secret is never briefly readable by others before a chmod. `adr-files.ts` `replaceFiles` then calls `chmod` on each temporary file, because the umask narrowed its mode and a replaced ADR file keeps its original permission bits.
- `syncDir` fsyncs the directory after a rename to make the rename durable, and ignores failures, because not every platform or file system allows fsync on a directory.
- `createFileExclusive` writes a temporary file and hard-links it into place, because `link` fails with `EEXIST` instead of replacing any existing entry, a dangling symlink included. Where hard links are unsupported it falls back to an exclusive `wx` create, which never replaces but can leave a partial file after a crash.
- `withLock` serializes every read-modify-write of a shared CLI file with an `O_EXCL` lock file holding `<pid> <host> <time> <nonce>`, so concurrent `login` and `logout` runs cannot write back a credential the other just deleted. A lock is stale when its pid is gone on this host or it is older than `staleMs` (default 10 minutes), even if its owner looks alive, because the pid may be reused or belong to another host; an empty or unparseable lock is stale only by age. Breaking renames the lock to a unique name and re-checks inode and content, so only one of two breakers succeeds; a lock whose token cannot be written is removed at once.

### Project binding (`apps/cli/src/config.ts`, `apps/cli/src/project-resolution.ts`, `apps/cli/src/commands/init.ts`, `apps/cli/src/commands/whoami.ts`)

- `.hivemind.json` is untrusted repository content. `packages/contract/src/config.ts` `hivemindConfigSchema` is strict and holds only `version` and `projectId`, because an API origin, command or credential in a committed file would let a cloned repository redirect the CLI or impersonate. `config.ts` reads it without following symlinks, only if it is a regular file (so a FIFO or device cannot block or flood the CLI), and enforces the 16 KiB cap while reading.
- `writeProjectConfig` creates a missing file with `createFileExclusive`, so two concurrent `init`s cannot both create it; the loser re-reads what the winner wrote, and two rounds cover a file appearing between the read and the create. `--replace` re-reads and replaces under `withLock` with an atomic rename, so each write is decided on exactly the content it replaces; a creating writer cannot interfere because creation succeeds only while no file exists. A symlinked or non-regular file is never replaced, even with `--replace`, and an interrupted write never leaves a partial file.
- `findProjectConfig` uses the nearest `.hivemind.json` and treats an unusable one as an error rather than falling back to an ancestor's, which would silently bind the command to a different Project. The walk stops at the first directory with a `.git` entry, so a linked worktree or submodule never inherits an enclosing checkout's binding, and it follows the physical path (`realpath` of the cwd, ignoring the shell's `$PWD`), as git does.
- `init` writes `.hivemind.json` at the top of the current git worktree (`bindingDirFor`), the same boundary `findProjectConfig` stops at, so what `init` writes is what later commands find. It reads the existing binding before any remote call, so a conflict creates nothing; it creates or reuses the remote Project before the local write; and it never deletes the Project, so `init --project <id>` can finish a partial run.
- Without `--replace`, `init` refuses with `CONFLICT` before creating anything when the repository is bound to a Project that the create could not resolve to. Creating with the bound Project's organization and slug is allowed, because the server reuses that Project.
- `whoami` reports an unreadable `.hivemind.json` as a warning and continues, because the binding does not change who the caller is.

### git (`apps/cli/src/git.ts`)

- `runGit` runs git with `execFile`, fixed argument arrays and nothing from the repository on its command line. It reduces the environment to `PATH`, `HOME`, `GIT_TERMINAL_PROMPT=0` and `LC_ALL=C`, so a caller's `GIT_DIR` and similar cannot point git at another repository, and passes `--no-optional-locks`, so a heartbeat's `git status` never writes the index and contends with the agent's own git commands. Outside a worktree or without git, the answers are explicit nulls.
- `parsePorcelainZ` reads `git status -z` output as bytes, so a path with spaces, newlines or a leading `-` stays one path; a name that is not valid UTF-8 is counted as omitted, never dropped silently. It strips a trailing `/`, because an untracked nested repository is listed as a directory `sub/` and touched paths are plain paths.
- `selectTouchedPaths` is deterministic (valid paths in `compareTouchedPaths` order, the first `MAX_COLLECTION_PATHS`), so `session heartbeat --collection-id` recovery re-derives the same manifest from an unchanged worktree.
- The ADR sync helpers (`gitResolveCommit`, `gitHasCommit`, `gitIsAncestor`, `gitListTree`, `gitReadBlob`) read one commit's tree, as ADR-0017 requires, and pass user-supplied revisions after `--end-of-options`, so a `--ref` value starting with `-` is always a revision, never an option. Helpers that take an object id check that it is a full hash before git runs.

## Consequences

- Changing any behavior listed here means updating this ADR in the same PR; the code no longer carries the reason next to it.
- The reproducible-archive chain (explicit commit and mtime, in-process tar, exact Node from `.nvmrc`) is what lets a release rerun compare assets instead of replacing them (ADR-0012). Breaking any link makes reruns fail on "differs from this build".
- `signAdHoc` exists because of a Bun bug in x86_64 re-signing. A Bun upgrade should re-check it; signing both targets stays harmless if Bun fixes it.
- The file-safety rules in `fs-safe.ts` and the escaping and redaction rules in `output.ts` and `redact.ts` are security boundaries: a new command that reads repository files, writes credentials or prints server text goes through them rather than around them.
- The exit-code invariant (`exitCodeForErrorCode(error.code)`) and the `--json` envelope rules are part of what released CLIs and scripts depend on (ADR-0009); a new CLI-only code that needs a non-1 exit must reuse an API code instead.
