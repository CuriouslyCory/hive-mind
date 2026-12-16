# The hivemind CLI

`hivemind` is the command-line client for hive-mind. It logs in to a hive-mind server, binds a repository to a Project and manages Project keys (M1), records Plans, Tasks, Sessions and Scopes for the agents working in that Project (M2, see [Coordination](#coordination-plans-tasks-sessions-and-scopes)), reserves ADR numbers and syncs the repository's ADRs into hive-mind (M4, see [ADRs](#adrs)), and keeps the Project's shared scratchpads (see [Scratchpads](#scratchpads)).

## Supported platforms

| OS | Architectures | Minimum |
|---|---|---|
| Linux with glibc | x64, arm64 | glibc 2.17. x64 needs a CPU with AVX2 (x86-64-v3). |
| macOS | x64 (Intel), arm64 (Apple silicon) | macOS 13 |

- Windows and musl-based Linux (Alpine) are not supported. The installer and the npm package refuse them.
- The minimums come from the Bun 1.4.5 runtime the binaries are built with. Bun recommends Linux kernel 5.6 or newer and runs on kernels back to 3.10.
- CI runs the binaries on Ubuntu 24.04 and macOS 15 runners. Older systems within the minimums are not tested.
- On Linux x64 without AVX2 the binary dies with SIGILL. The installer checks `/proc/cpuinfo` first, and the npm launcher prints a hint when this happens. There is no baseline (non-AVX2) build.

Each binary is standalone: it needs no Node or Bun on the machine.

## Install

The first public release, [v0.1.0](https://github.com/CuriouslyCory/hive-mind/releases/tag/v0.1.0), is published on GitHub, and the install script below installs it. The npm package is not published yet (see [npm](#npm)).

### Install script

```bash
curl -fsSL https://github.com/CuriouslyCory/hive-mind/releases/latest/download/install.sh | sh
```

The script downloads the archive for your platform and `SHA256SUMS` from the GitHub release, checks the archive's SHA-256, runs the new binary to check its version, and only then moves it into place with an atomic rename. On any failure the existing installation is left as it was. It never uses sudo and never edits shell startup files, so add the install directory to `PATH` yourself.

| Flag | Environment variable | Default |
|---|---|---|
| `--version <v>` | `HIVEMIND_VERSION` | the latest release (`0.1.0` and `v0.1.0` both work) |
| `--install-dir <dir>` | `HIVEMIND_INSTALL_DIR` | `~/.local/bin` |
| | `HIVEMIND_RELEASES_URL` | `https://github.com/CuriouslyCory/hive-mind/releases` (https only, except http on localhost and `file://` mirrors with a pinned version) |

Flags take precedence over the environment. To pass flags through the pipe, use `sh -s --`:

```bash
curl -fsSL https://github.com/CuriouslyCory/hive-mind/releases/latest/download/install.sh | sh -s -- --version 0.1.0
```

`install.sh` is not listed in `SHA256SUMS`; it is the script that does the verifying. The macOS binaries carry only an ad hoc signature, applied at build time with `codesign --sign -`: there is no Developer ID signing or notarization yet.

### npm

The npm package name is `@curiouslycory/hivemind`. The name is reserved on npm by a placeholder version, 0.0.0, that contains no CLI; the CLI itself is not published there yet, so the commands below do not work until it is.

```bash
npm install -g @curiouslycory/hivemind
hivemind --help
```

To run it without a global install:

```bash
npx @curiouslycory/hivemind --help
```

Use the scoped name. The unscoped `hivemind` package on npm belongs to someone else, so `npx hivemind` runs unrelated code.

The package is a small Node launcher and needs Node 18 or newer. The binary comes from one of four optional per-platform packages (`@curiouslycory/hivemind-linux-x64`, `-linux-arm64`, `-darwin-x64`, `-darwin-arm64`), so npm's integrity check covers it and no install script runs. Do not install with `--omit=optional`: the launcher then reports that the platform package is missing.

### Check the install

```bash
hivemind --version
# hivemind 0.1.0 (<commit>, bun-linux-x64)
```

## Choosing the server

Every command talks to one backend origin, chosen in this order:

1. `--server <origin>`
2. `HIVEMIND_URL`
3. the built-in default, `https://hivemind.curiouslycory.com`

The value must be an origin only: `https://host[:port]` with no path, query, fragment or user info. Plain http is accepted only for `localhost`, `127.0.0.1` and `[::1]`, for local development. Logins are stored per origin, so a login for `http://localhost:3000` is never sent to production. The CLI never follows a redirect from the API. `.hivemind.json` never sets the server.

## Logging in

```bash
hivemind login
```

1. The CLI starts a device login and prints a URL (`<origin>/device`) and an 8-character code such as `ABCD-EFGH` on stderr. In a terminal it also tries to open the browser.
2. In the browser, sign in to hive-mind with GitHub if you aren't signed in. The page shows the code. Check that it matches the one in your terminal, then choose **Approve** or **Deny**.
3. The CLI polls the server until you decide, then stores the login and shows who you are logged in as. The token is never printed.

Approving gives the CLI a login session as your User, with access to all your organizations. The code is valid for 10 minutes.

| Outcome | Error code | Exit |
|---|---|---|
| You denied the request | `FORBIDDEN` | 3 |
| The code expired before you decided | `LOGIN_EXPIRED` | 1 |
| The server ended the flow for another reason | `LOGIN_FAILED` | 1 |
| Ctrl+C | `CANCELLED` | 1 |

Nothing is stored unless the login succeeds.

- **Without a terminal** (stdin or stderr is not a TTY, as in CI or an agent's shell), `login` prints the URL and code and waits. It never reads stdin and never opens a browser. If the origin's current login is kept in the Keychain or Secret Service, `login` cannot revoke or delete it without a terminal, so it fails with `TERMINAL_REQUIRED` (exit 1) before contacting the server and changes nothing. Run `hivemind logout` in a terminal first, or use `HIVEMIND_TOKEN`.
- **Lifetime.** The login is a better-auth login session token. It expires 7 days after it was last extended, and the server extends it on use: a request made at least one day after the last extension moves the expiry to 7 days after that request. A login that goes unused for 7 days therefore expires, and one used at least every 6 days does not. There is no refresh token: when the login expires, commands exit 3 and you run `hivemind login` again.
- **Logging in again** replaces the stored login for that origin. After the new login is stored, `login` asks the server to revoke the previous token. If the previous login cannot be read or revoked, `login` prints a warning and still succeeds; that token stays valid until it expires. If the new login cannot be stored, `login` revokes the new token, keeps the previous login and fails.
- **With `HIVEMIND_TOKEN` set** to a non-empty value, `login` warns, stores the new login anyway, and `HIVEMIND_TOKEN` keeps taking precedence until you unset it.

## Credentials

### Which credential a command uses

1. `HIVEMIND_TOKEN`, when set and non-empty. Nothing else is read. If the server rejects it, the command exits 3; it never falls back to the stored login. An empty `HIVEMIND_TOKEN` counts as unset.
2. Otherwise, the stored login for the chosen origin.
3. Otherwise, the command exits 3 with `UNAUTHORIZED` ("not logged in").

`HIVEMIND_TOKEN` takes either a login token or a Project key. Agents and CI should use a Project key.

If the server cannot check a token, for example because its database is unavailable, it answers 500 rather than 401, and the command exits 1 with `INTERNAL_SERVER_ERROR`. This applies to login tokens and Project keys. A token the server rejects with 401 (`UNAUTHORIZED`, exit 3) was checked and found invalid; after exit 1 the token may still be valid, so keep it and try again later.

### Where a login is stored

| Platform | First choice | Fallback |
|---|---|---|
| macOS, in a terminal | Keychain (service `hivemind`, account = origin) | credentials file |
| Linux, in a terminal | Secret Service through `secret-tool` (Debian/Ubuntu package `libsecret-tools`), attributes `service hivemind` and `origin <origin>` | credentials file |
| Any platform, no terminal | credentials file only | none |

- **Fallback.** If the OS store is unavailable (for example no `secret-tool`, no Secret Service, no login collection or a locked collection) or `secret-tool` does not finish within 5 seconds, `login` stores the token in the credentials file and prints a warning saying so. If the OS store answers with any other error, `login` fails with `CREDENTIAL_STORE_ERROR` instead of putting the token somewhere you did not expect.
- **No terminal, file only.** Both OS stores can show an unlock or access dialog, so a run without a TTY never touches them. A login stored in the Keychain or Secret Service is therefore invisible to non-interactive runs: most commands exit 3 with `UNAUTHORIZED`, and the error says where the login is. `login` and `logout` would have to revoke or delete that login, so without a terminal they fail with `TERMINAL_REQUIRED` (exit 1), change nothing and keep the stored login, so that a later `hivemind logout` in a terminal can still revoke and delete it. Use `HIVEMIND_TOKEN` in those environments.
- **The Keychain addon (macOS).** The macOS binaries reach the Keychain through `@napi-rs/keyring`'s Node-API addon, which is embedded in the binary. Before loading it, the CLI writes a copy to `~/Library/Caches/hivemind/native/keyring-<sha256>.node` and loads that copy. The directory must be owned by you with mode 0700, and the copy is checked on every load: it is reused only if it is a regular file owned by you, mode 0600, with exactly the embedded bytes; anything else is replaced. If the directory fails these checks, the Keychain is treated as unavailable and the credentials file is used. `TMPDIR` plays no part. Each new addon version adds a copy of about 0.5 MB, and old copies are not deleted.
- **The credentials file** is `$XDG_CONFIG_HOME/hivemind/credentials.json` when `XDG_CONFIG_HOME` is an absolute path, otherwise `~/.config/hivemind/credentials.json`. The directory is 0700 and the file 0600. The CLI refuses a symlinked file, a file or directory owned by another user, and (for reads) a file that group or others can read; `chmod 600` fixes the last case.
- **Layout.** The file has one entry per origin. An entry holds either the token itself or a pointer to the OS store that holds it (`{ "store": "keychain" }` or `{ "store": "libsecret" }`, no secret). Only the store the entry names is read, so a token left in another store is never used.

### Logging out

```bash
hivemind logout
```

`logout` deletes every local copy of the login for the origin (OS store and credentials file), then asks the server to revoke the token. If the server cannot be reached or refuses, the local copies are already gone and the command exits 1 with `REVOCATION_FAILED`, because the token may stay valid on the server until it expires. In a terminal, if the credentials file points to an OS store entry that is missing or cannot be read, `logout` deletes the pointer and also exits 1 with `REVOCATION_FAILED`, since it had no token to revoke.

Without a terminal, `logout` cannot open the Keychain or Secret Service. If the login is kept there, `logout` fails with `TERMINAL_REQUIRED` (exit 1) and changes nothing; run `hivemind logout` in a terminal. A login kept in the credentials file is logged out normally.

`logout` never changes or revokes `HIVEMIND_TOKEN`; to revoke a Project key, use `hivemind key revoke`.

## Binding a repository: `.hivemind.json`

`hivemind init` writes `.hivemind.json`, which binds a repository to one Project. Commit it. It contains exactly this and nothing else:

```json
{
  "version": 1,
  "projectId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
}
```

It never holds a server address or a credential. The file is limited to 16 KiB.

**Discovery.** Commands that need a Project look for `.hivemind.json` starting in the current directory (with symlinks resolved) and walking up through its parents:

- The first `.hivemind.json` found is used. If that file is malformed, the command fails; it does not fall back to a file further up.
- The walk stops after the first directory that contains a `.git` entry, so a linked git worktree or a submodule inside another checkout does not pick up the outer checkout's binding. Outside a git repository the walk goes up to `/`.
- A `.hivemind.json` that is a symlink is an error.

| Error code (exit 1) | Meaning |
|---|---|
| `CONFIG_TOO_LARGE` | larger than 16 KiB |
| `CONFIG_INVALID_JSON` | not valid UTF-8 JSON |
| `CONFIG_UNSUPPORTED_VERSION` | an integer `version` other than 1; upgrade the CLI |
| `CONFIG_INVALID` | any other shape, such as extra keys or a `projectId` that is not a uuid |

### `hivemind init`

```bash
hivemind init                                          # create from the repository directory
hivemind init --name 'Web app' --slug web-app          # choose the name and slug
hivemind init --project <id>                           # link an existing Project
```

- **Where it writes.** At the top of the current git worktree (the nearest directory with a `.git` entry), or in the current directory outside git.
- **Default behavior.** With a user login, `init` keeps an existing binding. In an unbound repository it creates a Project named after the directory where it writes the file. For example, `Example_Studio` becomes a Project named `Example_Studio` with slug `example-studio`. Pass `--replace` to start from the directory name again.
- **Creating.** Any Member can create a Project in their organization. Supply both `--name` and `--slug` to override the defaults or if the directory cannot supply valid values. Names are up to 120 characters. Slugs are lowercase letters, digits and hyphens, up to 63 characters. If the organization already has a Project with that slug, the same name and the same repository URL, the server reuses it. Different data produces `CONFLICT` (exit 2).
- **Organization choice.** `--org <id>` picks the organization. Without it, `init` uses your only organization if you have one, offers a choice in a terminal if you have several, and fails with `USAGE_ERROR` without a terminal.
- **Sharing a Project.** Open the Project overview in the dashboard, select **Copy init command** and run the copied `hivemind init --project <id>` in the other repository. This leaves the Project’s original repository URL intact.
- **Repository URL.** `--repo-url` defaults to the `origin` git remote. A remote URL that contains credentials is dropped, never stored or printed.
- **Existing file.** A file that already binds the same Project is left alone. A file that binds a different Project is a `CONFLICT` (exit 2), checked before anything is created on the server, unless you pass `--replace`.
- **Partial failure.** If the Project was created but the file could not be written, the error gives the Project id; rerun with `hivemind init --project <id>`. The Project is not deleted.
- **As a Project key.** With no flags, `init` links the key's own Project. `--project` with another Project gets `NOT_FOUND` (exit 4), and `--name` gets `FORBIDDEN` (exit 3).

#### Optional hooks

After creating or replacing `.hivemind.json`, `init` asks which harnesses should report Sessions automatically. Enter one number or several separated by commas, such as `1,3` for Codex and Antigravity. Press Enter to skip. An unchanged binding, a non-interactive run or `--json` skips the hook prompt.

Each choice runs the same installer as `hivemind harness install <harness>` beside the binding. If one install fails, `init` tries the remaining choices, keeps the binding and successful installs, and exits with an error. Use the printed install command to retry. You can also install later or preview changes with `--dry-run`.

Review and commit the hook files with `.hivemind.json`. Each host still needs the CLI on its `PATH`, a login or Project key, and workspace trust. Follow the activation steps for [Codex and T3 Code](#codex-cli-and-t3-code), [Claude Code](#claude-code) or [Antigravity](#google-antigravity).

## Project keys

A Project key is an organization credential bound to one Project, for CI and headless agents. It can identify itself (`whoami`), read and link its own Project, and use every coordination, ADR and scratchpad command in that Project: each key holds all coordination permissions, `adr:read`, `adr:write`, `scratchpad:read` and `scratchpad:write`, including keys created before those commands existed (ADR-0014, ADR-0017, ADR-0032). It cannot list organizations, create Projects or manage keys. A key belongs to the organization, not to the User who created it: it keeps working after that User leaves the organization, until it is revoked or expires.

Only organization owners can create, list and revoke keys, and only with a user login. The key commands act on the Project given by `--project <id>`, or else the one in the nearest `.hivemind.json`; with neither they fail with `USAGE_ERROR`.

```bash
hivemind key create --name ci --expires-in-days 90 > key.txt
hivemind key list
hivemind key revoke <keyId>
```

- **`key create`** prints the secret exactly once, on stdout (as `data.secret` with `--json`). It cannot be shown again. Details and the warning go to stderr, so redirecting stdout captures only the secret. Store it right away, for example as a `HIVEMIND_TOKEN` CI secret. `--expires-in-days` takes 1 to 365; without it the key never expires. Creation is never retried: if the command times out, loses the connection, gets an unreadable answer or a server error (5xx) after sending the request, the key may exist anyway, so check `key list` and revoke keys you cannot use.
- **`key list`** shows the Project's enabled, unexpired keys: id, name, creation time and expiry. Secrets are never listed.
- **`key revoke <keyId>`** deletes the key at once. Requests with it then exit 3. An unknown or already revoked key is `NOT_FOUND` (exit 4).

Using a key:

```bash
HIVEMIND_TOKEN="$(cat key.txt)" hivemind whoami
```

## Coordination: Plans, Tasks, Sessions and Scopes

These commands record what the agents working in one Project plan and do. The terms are defined in `CONTEXT.md`; the rules behind them are in ADR-0014. All work with a user login or a Project key and use the nearest `.hivemind.json`. Manual commands can override the Project with `--project <id>`.

### A typical run

```bash
export HIVEMIND_SESSION="$(hivemind session start --agent claude-code --intent 'Fix parser error positions')"
hivemind status
hivemind scope add 'packages/parser/**'
hivemind scope check
hivemind task claim 7a2e3d4c-5b6a-4f90-8b1c-2d3e4f5a6b7c
hivemind task start 7a2e3d4c-5b6a-4f90-8b1c-2d3e4f5a6b7c
hivemind session heartbeat                 # every 60 seconds while working
hivemind plan log PLAN-3 --message 'Error positions now count code points.'
hivemind task done 7a2e3d4c-5b6a-4f90-8b1c-2d3e4f5a6b7c
hivemind session end --summary 'Fixed error positions. PLAN-3 has one open Task.'
unset HIVEMIND_SESSION
```

`session start` prints only the Session id on stdout, so the `export` line captures it.

### Which Session a command uses

1. `--session <id>`
2. `HIVEMIND_SESSION`, when set and non-empty. An empty value counts as unset.

The CLI never picks a Session from the server's list of live Sessions. A value that is not a UUID, from either source, is `USAGE_ERROR` (exit 1) before any request.

- **Required** by `task claim`, `release`, `start`, `block` and `done`; `session heartbeat`, `update`, `attach` and `end`; and every `scope` command. Without a Session they fail with `USAGE_ERROR`.
- **Optional attribution** on `plan create`, `plan edit`, `plan status`, `plan log --message`, `plan decide`, `task add`, `adr new`, `adr sync`, and the `pad` commands that write: when a Session is set, the Event names it as the actor Session. It must then be one of your Sessions and not ended or abandoned, so unset `HIVEMIND_SESSION` after `session end`; otherwise these commands fail with `CONFLICT` (exit 2).
- `status` uses the Session to fill `myClaims`. Both `status` and `briefing` can attribute token estimates to the selected Session. For reads that use an inherited Session only for usage accounting (`briefing`, `backlog show` and `backlog recommend`), a malformed environment value is ignored. `session show`, `session claims` and `session log` take the Session as an argument or from these two sources.

Your Sessions are the ones started by the same principal: the same User (through any of that User's logins) or the same Project key. A Session started with a Project key cannot be used with a user login, and the reverse.

### Token overhead and avoided work

Run `hivemind usage` in a bound checkout or pass `--project <id>`. The default covers all recorded measurements for the Project across machines, including calls without a Session. Use `--session <id>` to isolate one run. The report ignores `HIVEMIND_SESSION`. Use ISO timestamps with a time zone to select a period, including `--since` and excluding `--until`.

```sh
hivemind usage
hivemind usage --session "$id" --json
hivemind usage --since 2026-12-01T00:00:00Z --until 2027-01-01T00:00:00Z \
  --input-rate 2 --output-rate 10 --json
```

The example prices are illustrative USD per million tokens. Supply both rates to estimate cost. The CLI multiplies context tokens by the input rate and report tokens by the output rate, adds the two and divides by one million. Without rates, `data.estimatedCostUsd` is null. `data.rows` groups measurements by source and encoding. `data.totals` sums each count and `data.estimatedTokens` combines both token counts. Check `totals.measurements` for an empty sample.

| What the CLI measures | Included text |
|---|---|
| Hook context | The final bounded instructions and data sent in Codex and Claude Code additional context or Antigravity injected messages. Starts, prompts, children and pickup conflicts have separate rows. For a custom `hook` adapter the proxy is the serialized briefing and pickup it receives. |
| CLI context | Successful stdout in the chosen human or JSON format, including acknowledgments. Covers `briefing`, `status`, `scope check`, `backlog show`, `backlog recommend`, `backlog pickup` and the report commands below. |
| Reports | Submitted checkpoint values, Session intent, status or end summary, Plan log entries and decisions, scratchpad Notes and Task block reasons. Includes file and stdin content read by those commands. A checkpoint routed to several destinations counts once. |

The CLI uses the same local `o200k_base` tokenizer for every harness. These estimates measure text crossing the CLI boundary. A human can run a command, an agent can reuse text and a host can truncate output. The CLI cannot see model reasoning, tool call syntax, caching, subsequent reuse of context, actual provider billing or exploration outside hive-mind. It reads no transcript. Automatic heartbeats and generated end summaries involve no model call. An explicit `session heartbeat` counts its printed output and any supplied status. A new invocation counts again even if it repeats a write. Running `usage` adds no measurement.

**Interpreting possible savings.** Overlaps, backlog steps held by other Sessions in hook briefings and handoffs count appearances. Repeated warnings may describe the same work. A hook pickup conflict shows that a request encountered contention. No automatic signal proves how much work was avoided. When a briefing actually changes the next action, report it once with an existing checkpoint. Choose `conflict`, `duplicate-work` or `exploration` and put the concrete reason in the outcome.

```sh
hivemind checkpoint --session "$id" --avoided exploration \
  --outcome "Used the prior handoff to locate the parser entry point" --next "Check error spans"
```

The category is an optional self-report in usage data. It never changes Task state or subtracts tokens from cost. For a future savings study, compare similar Tasks with and without briefings using independent model usage and file-read counts. Review the relevant Session handoffs for evidence and compare per completed Task, including retries.

**Collection and privacy.** Updated CLIs and servers collect by default from installation onward. Set `HIVEMIND_USAGE=0` in the CLI or harness environment to opt out, including self-reports. After a supported command the CLI makes one best-effort request to the same server. The measurement contains identifiers, source, encoding, numeric counts and any avoided-work category. The server timestamps it. No report text, paths, prompts or credentials go into usage storage. Normal coordination writes still save their usual content. Failures, older clients and offline callbacks can leave gaps. The report cannot reconstruct earlier usage.

`GET /api/v1/projects/{id}/usage` accepts `sessionId`, `since` and `until`. It requires Project and Session read access. `POST` on the same route needs Session write access and accepts a Session only from its owner. A repeated measurement UUID within one Project adds nothing. See the [usage contract](../packages/contract/src/usage.ts).

### Identifiers and access

- **Plan:** its Project-local key, `PLAN-N` in uppercase (numbered from 1 in creation order), or its UUID.
- **Task, Session, Scope:** UUID only. `plan show` lists Task ids, `session start` prints the Session id, `scope list` lists Scope ids.
- Any Plan, Task, Session, Scope or Event of the Project can be read.
- Changing a Session, or acting through it on a Task or a Scope, needs your own Session. A Session of this Project that someone else owns is `FORBIDDEN` (exit 3). A Session id that does not exist, or belongs to another Project, is `NOT_FOUND` (exit 4). Attribution (above) follows the same rule: someone else's Session of this Project is `FORBIDDEN`, and a missing or other-Project one is `NOT_FOUND`.
- Any id from another Project gets the same `NOT_FOUND` as an absent one.
- A state that does not allow the action is `CONFLICT` (exit 2), with the reason in the message.

### Plans

| Status | Can move to |
|---|---|
| `draft` | `active`, `abandoned` |
| `active` | `paused`, `done`, `abandoned` |
| `paused` | `active`, `done`, `abandoned` |
| `done`, `abandoned` | nothing: both are final |

- `plan create` makes a `draft` Plan, or an `active` one with `--status active`, and prints its key.
- `plan status <plan> <status>` takes `active`, `paused`, `done` or `abandoned`. The current status is a no-op (`changed: false`); a move not in the table is `CONFLICT`. `done` needs every Task done and no claims left. `abandoned` releases the remaining claims and reports how many in `releasedClaimCount`.
- Tasks can be claimed and started only in an `active` Plan. In a `paused` Plan the current holders can still heartbeat, block, finish and release.
- In a `done` or `abandoned` Plan, `plan log --message` and `plan decide` still work; `plan edit` and `task add` are `CONFLICT`.
- `plan log <plan>` without `--message` lists the Plan's Events, log entries and decisions included, newest first. A Session attached to the Plan when it ends adds its `session end` summary there too.
- `plan decide <plan> <text>` records a decision as a `plan.decision_recorded` Event. It is shown in the dashboard's Decisions panel and in the Plan's activity (`plan log`). Quote the text: it is one line, trimmed, of 1 to 500 characters, with no line breaks (U+2028 and U+2029 included) or other control characters; anything else is `USAGE_ERROR` (exit 1) before any request. Put longer reasoning in `plan log --message`.

### Tasks

A Task's status is `todo`, `in_progress`, `blocked` or `done`. Claiming is separate from the status: a claim does not change it.

| Command | Needs | Result |
|---|---|---|
| `task add <plan> --title <t>` | Plan not `done` or `abandoned` | a `todo` Task at the end of the Plan; prints its id |
| `task claim <taskId>` | live Session, `active` Plan, Task not `done`, and the Task unclaimed, its lease expired, or its holder no longer live | your claim, with a lease that expires 5 minutes later |
| `task start <taskId>` | your unexpired claim, `active` Plan | `todo` or `blocked` becomes `in_progress` |
| `task block <taskId> --reason <r>` | your unexpired claim, `active` or `paused` Plan | `blocked`, with the reason |
| `task done <taskId>` | your unexpired claim, `active` or `paused` Plan | `done`; the claim is cleared |
| `task release <taskId>` | live Session | your claim is cleared; the status stays |

- Repeating an action whose result is already in place is a no-op with `changed: false` and no Event: claiming a Task you validly hold (this does not extend the lease), starting an `in_progress` Task, blocking with the same reason, finishing a `done` Task, releasing an unclaimed Task.
- Starting, blocking or claiming a `done` Task is `CONFLICT`. Releasing another live Session's claim is `CONFLICT`.
- A claim held by another live Session is `CONFLICT` (exit 2), naming the holder's Session id and intent:

  ```json
  { "schemaVersion": 1, "command": "task claim", "ok": false, "error": { "code": "CONFLICT", "message": "https://hivemind.curiouslycory.com: The Task is claimed by Session 5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9 (intent: \"Run the coordination checks\")." } }
  ```

- **`--steal`** takes over a claim that another live Session holds. Use it only when you know the holder has stopped working on the Task, for example after asking its owner. A holder that stopped heartbeating does not need it: its claim becomes claimable when the lease expires or the Session goes stale. The takeover writes two Events: `task.released` with reason `stolen`, affecting the former holder, then `task.claimed` naming it in `stolenFromSessionId`. Both Sessions' `session log` show it; `data.stolenFromSessionId` is set, and stderr says `Took the claim over from Session <id>`. From then on the former holder's heartbeats, releases, starts, blocks and dones cannot change the new claim.

### Sessions and timing

A Session is `active` or `idle` while live, `stale` after 5 minutes without a heartbeat, `abandoned` after 30, and `ended` after `session end`. Each boundary is inclusive: at exactly 5 minutes the Session is stale.

| Since the last heartbeat | Status | What it can do |
|---|---|---|
| under 5 minutes | `active` or `idle` | everything; its Scopes take part in overlap checks |
| 5 to 30 minutes | `stale` | heartbeat, `session update` (except `--status`), `session attach`, `session end`. It cannot claim, work on Tasks or change Scopes, its Scopes leave overlap checks, and other Sessions can claim its Tasks |
| 30 minutes or more | `abandoned` | only `session end`, to record its first summary; it stays `abandoned` |

- **Claim leases** last 5 minutes from the claim or its last renewal. A heartbeat renews the Session's unexpired claims. An expired lease is never renewed: a heartbeat releases it, and any Session can claim the Task. A stale Session that heartbeats loses its expired claims, becomes `active` again and must claim those Tasks again.
- **Database time decides.** Every request computes these statuses and lease expiries from the database clock, whatever the stored status says. The minute sweep only writes the stored status and its Events later (`docs/setup.md`, H8).
- Heartbeat every 60 seconds. A few missed heartbeats then do not make the Session stale or let its leases expire.
- `session start --agent <name> --intent <text>` records the agent (up to 120 characters), the intent (one line, up to 2,048 characters), the hostname and, inside a git worktree, the branch and commit. Outside git, on a detached HEAD or before the first commit, the branch or commit is left empty.
- `session update` changes `--agent`, `--intent`, `--status active|idle`, or with `--git` rereads the branch and commit (and clears them outside git). A status change is not a heartbeat: on a stale Session `--status` is `CONFLICT` (exit 2), so heartbeat first, or pass `--status` to `session heartbeat`.
- `session attach --plan <plan> [--task <taskId>]` sets the Session's focus; `--detach` clears it. Attaching neither claims nor releases a Task.
- `session end --summary <markdown>` records the summary, ends the Session and releases its claims. Task statuses are kept. The same summary again is a no-op; a different one is `CONFLICT`.

### Codex CLI and T3 Code

Use a build with `hivemind harness --help` on the Codex host's `PATH`. Release 0.1.0 predates this integration. Log in on that machine, bind the repository with `hivemind init` and run these commands in the checkout.

```bash
hivemind whoami
hivemind harness install codex --dry-run
hivemind harness install codex
hivemind harness doctor codex
```

Start Codex in the trusted checkout. Review the commands and enable them in `/hooks`. Run doctor again and check for `host enabled`. The installer never accepts trust for you. For T3 Code, do this with the same local Codex installation, `CODEX_HOME`, environment and checkout as the provider. Start a fresh conversation after setup. Check the timestamp again from that worktree. If T3 runs on a different machine, install there. A local CLI check cannot confirm that a different host loaded the hooks.

Installation merges eight command groups into `.codex/hooks.json` beside the binding. Review and commit the portable hook file with `.hivemind.json` to share it across worktrees. Every machine needs its own CLI login or Project key. For a non-default server, set `HIVEMIND_URL` in the host environment. The hook file contains no server, machine path or credential. Keep the binding, origin and principal stable while a run is live.

| Command | Behavior |
|---|---|
| `harness install codex`, `harness upgrade codex` | Add missing groups and deduplicate exact matches. Existing user hooks and settings survive. An edited hive-mind group stops the write for review. |
| `harness doctor codex` | Check the file, ask the local Codex app-server which hooks it loaded, then show the last successful callback in this checkout and the latest attempt. |
| `harness disable codex`, `harness enable codex` | Opt out or back in locally for the bound Project and server across worktrees. Disabling stops new reports and helper renewal. Existing Sessions expire normally. |
| `harness uninstall codex` | Remove the exact installed groups. Close running conversations first so their end hooks can fire. Restart Codex after changing registrations. |

Use `--dry-run` on any mutating command. With `--json`, installation changes are event names in `data.changes`. Doctor reports `configured`, `disabled`, `host`, `version`, `modified`, `receipt`, `limitations` and `hint`. For Codex, `version` is null and `limitations` is empty. A null receipt means no callback was recorded here. The receipt stores timestamps, event name and a bounded failure code locally under the CLI configuration directory. A past success says nothing about whether the current configuration is trusted.

- **Missing, disabled or review-required** — check Project trust and the eight entries in `/hooks`. Also check the host's hooks feature, CLI version and `PATH`. Remove duplicate registrations from other layers if doctor reports duplicates.
- **Unknown host** — Codex was unavailable or its app-server did not answer the hook listing in time. Verify the executable and environment used by the provider.
- **Enabled with no recent success** — verify `hivemind` is on the host's `PATH`, check `hivemind whoami` there and check the binding and network. An unbound or opted-out Project posts nothing.

**Lifecycle.** The installed `harness callback codex` command accepts up to 4 MiB of JSON on stdin. It extracts event, identity and optional hive-mind metadata and classifies work locally. It never opens the transcript or forwards prompts, tool bodies or conversation text. The shell supplies the parent PID. The adapter combines process identity with Codex's session ID and the worktree. `SessionStart` (including resume and compaction) and `UserPromptSubmit` deliver a bounded briefing with the Session ID, overlaps and handoff guidance. Shared text is untrusted. `PostToolUse` reports activity. `Stop` and `Interrupt` mark the Session idle. `SubagentStart` and `SubagentStop` use a separate Session per child ID. Only `SessionEnd` finalizes the parent. Closing a tab might leave a host conversation open. A dead process stops renewal, and starting a new host process creates a new run under the same thread reference. The hooks never complete Tasks.

**Verification for #54.** On Linux x64, the unpacked CLI archive ran outside this repository with Codex 0.178.0 and an isolated local model fixture. Codex CLI delivered the briefing and ended one Session. A separate `codex app-server --stdio` run, the provider interface used by T3 Code, reported all eight trusted hooks, delivered context on two turns, kept one Session and ended it at shutdown. The T3 Code 0.1.16 desktop UI, other host versions and remote or cloud providers were not exercised. The app-server test used a protocol client. The live dashboard test uses the installed commands with redacted Codex events and real Postgres.

To repeat the smoke test with a packaged CLI and a test Project:

1. In two worktrees, install and review the hooks above. Open the Project dashboard. Start Codex CLI in one and a local Codex conversation in T3 Code in the other.
2. Ask each to edit the same repository-relative scratch file. Check for two live Sessions, the overlap, and a fresh doctor receipt in each checkout. Confirm the second briefing names the first Session.
3. Interrupt one turn, resume and compact. Verify that the same Session stays live. Try a child run and check that finishing it leaves the parent intact.
4. Close the conversations and their host processes normally. Check the summaries and released claims. Repeat with reporting disabled, then re-enable, upgrade and uninstall. Check that unrelated hooks still work.

The automated fixtures are `apps/cli/test/codex.test.ts` and `apps/web/test/e2e/harness-flow.spec.ts`. The latter runs the installed Codex commands in one linked worktree and the Claude Code commands in another, then checks the open dashboard without a reload.

### Claude Code

Claude Code uses the same installer, callback handler, briefing, payload allowlist, local state and opt-out as Codex. Use a build with `hivemind harness --help` on the `PATH` of the machine that runs Claude Code, log in there and bind the checkout with `hivemind init`.

```bash
hivemind harness install claude-code --dry-run
hivemind harness install claude-code
hivemind harness doctor claude-code
```

Installation merges ten command groups into the Project settings file `.claude/settings.json` beside the binding: `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `StopFailure`, `Interrupt`, `SubagentStart`, `SubagentStop` and `SessionEnd`. Permissions, environment, other settings and other hooks in that file survive install, upgrade and uninstall. `.claude/settings.local.json` and your user settings are never written. Commit `.claude/settings.json` with `.hivemind.json` to share it across worktrees. The `install`, `upgrade`, `disable`, `enable` and `uninstall` commands behave as in the Codex table, with `claude-code` as the harness and `.claude/settings.json` as the file.

**Activation.** Accept the workspace trust prompt the first time Claude Code opens the checkout. Install before you start a session. A session that was already running might not pick up the change, so restart it. `/hooks` in the session lists the ten entries. Claude Code runs a handler that appears in several settings files only once, so a copy in user or local settings does not double the reports.

**Doctor.** Claude Code has no interface that lists the hooks a running session loaded. As a replacement, doctor reads the settings files in precedence order (managed, local, Project, user) and reports `host`:

- **allowed** — no settings file turns hooks off.
- **disabled** — the winning `disableAllHooks` is `true`. Remove it or set it to `false` in the Project's local settings.
- **managed-only** — managed settings set `allowManagedHooksOnly`, which blocks Project hooks. An administrator must allow them.
- **unknown** — a settings file is not valid JSON.

`version` is the output of `claude --version`, or null when `claude` is not on the `PATH` of the doctor command. Hosts such as T3 Code can run a bundled Claude Code that is not on `PATH`. `limitations` states that doctor cannot see the loaded hooks. A past callback timestamp is the evidence that a session ran them.

**Lifecycle.** The callback reads the same identity fields as the Codex callback and classifies work locally. It ignores tool input and output, assistant messages, errors and transcript paths. `$PPID` is the Claude Code process. `SessionStart` with `startup` starts a Session; `resume`, `compact`, `clear` and `fork` resume it or start one for a new Claude Code session ID. `SessionStart`, `UserPromptSubmit` and `SubagentStart` deliver the briefing. `PostToolUse` and `PostToolUseFailure` report activity. `Stop`, `StopFailure` and `Interrupt` mark the Session idle and keep it live. A tool call inside a subagent carries the subagent's ID and counts toward the child Session, which `SubagentStop` ends. Compaction reports a `SubagentStop` with no start; it is ignored. `SessionEnd` finalizes the run, including `/clear` and `/resume`, which end the old Claude Code session before the next one starts. Claude Code allows `SessionEnd` hooks 1.5 seconds unless a hook sets a longer timeout, and this hook sets 7. If Claude Code stops the hook earlier, the helper sees the process exit and the Session expires on the normal timeline.

**Session identity.** On the parent's `SessionStart`, the callback appends `export HIVEMIND_SESSION=<id>` to the file named by `CLAUDE_ENV_FILE`. Claude Code runs that file before each Bash command in the same session, so `hivemind` commands run by the agent use the reported Session. It replaces any `HIVEMIND_SESSION` inherited from the shell that started Claude Code, and nothing outside that Claude Code session sees it. Subagents run Bash in the parent's environment, so their briefing names the child Session to pass with `--session`. The export names the Session ID the run creates, even when that first callback is offline or denied, so a later callback that recovers recording creates the same Session. If the file cannot be written, the callback reports `session-env-unavailable` and the briefing still names the Session.

**Verification for #55.** On Linux x64 with Claude Code 2.1.348 and Codex CLI 0.178.0, a real headless Claude Code run (`claude -p --model haiku`, stream-json input) in one linked worktree and the installed Codex hook commands in the other ran against `next dev` and Postgres. The task never mentioned hive-mind. Results: two distinct Sessions on the dashboard; the briefing in the Claude Code transcript on every start and prompt; an `export HIVEMIND_SESSION` line for that Session in the session environment file, although Claude Code was started with a different inherited value (a separate probe confirmed that Bash commands see such exports); a Task claim, made during a 100-second `sleep`, renewed by the helper before the tool finished; the shared `shared.ts` overlap in the next briefing and on the dashboard; `Stop` left the Session idle and live; closing input ran `SessionEnd`, which recorded the summary and released the claim. Separate headless runs observed `Interrupt` on an interrupted turn, `PostToolUseFailure`, `SessionStart` with `resume` and `compact`, and the compaction `SubagentStop`. Doctor reported `host allowed` and version 2.1.348 before the run and a successful `SessionEnd` receipt after it. An unbound repository with the same hooks returned `{}` on every callback and wrote no state. `StopFailure` and `clear` were not triggered live; their fixtures follow the 2.1.348 Agent SDK types. The interactive terminal UI, the `/hooks` review screen, T3 Code's Claude provider and other versions were not exercised.

The automated fixtures are `apps/cli/test/claude-code.test.ts`, which replays sanitized Claude Code 2.1.348 payloads from `apps/cli/test/fixtures/claude-code/events.json` with their expected outputs, and `apps/web/test/e2e/harness-flow.spec.ts`.

### Google Antigravity

Use a build with `hivemind harness --help` on the Antigravity host's `PATH`. Release 0.1.0 predates this integration. Log in on that machine, bind the repository with `hivemind init` and run these commands in the checkout.

```bash
hivemind whoami
hivemind harness install antigravity --dry-run
hivemind harness install antigravity
hivemind harness doctor antigravity
```

Installation adds one named `"hivemind"` entry to `.agents/hooks.json` beside `.hivemind.json`, leaving unrelated hook entries, `.agents/skills/` and other settings untouched. Review and commit `.agents/hooks.json` with `.hivemind.json` to share it across worktrees. The hook file contains no server URL, machine path or credential. Every machine needs its own CLI login or Project key; set `HIVEMIND_URL` in the host environment for a non-default server.

**Trust and activation.** The installer never accepts workspace trust for you. Open the trusted checkout in Antigravity CLI (`agy`), an ACP editor integration (`agy acp`), Antigravity App or Antigravity IDE. Inspect loaded hooks in Antigravity CLI with `/hooks`, or in Antigravity App and IDE under `... > Customizations > Hooks`. Start a new conversation and run `hivemind harness doctor antigravity` again to confirm a fresh `Last successful callback` timestamp.

| Command | Behavior |
|---|---|
| `harness install antigravity`, `harness upgrade antigravity` | Add missing `"hivemind"` events in `.agents/hooks.json`. Existing user hooks and settings survive. Any edited `"hivemind"` entry or `"enabled": false` stops the write for review. |
| `harness doctor antigravity` | Check `.agents/hooks.json`, check `~/.gemini/config/hooks.json` for duplicates, probe `agy --version`, show the last successful callback and expose Antigravity hook limitations. |
| `harness disable antigravity`, `harness enable antigravity` | Opt out or back in locally for the bound Project and server across worktrees without editing `.agents/hooks.json`. Disabling stops new reports, helper renewal and exit finalization. |
| `harness uninstall antigravity` | Remove the exact `"hivemind"` entry from `.agents/hooks.json` (deleting the file only if empty and keeping `.agents/` intact). Restart Antigravity after changing registrations. |

Use `--dry-run` on any mutating command. With `--json`, installation changes are event names in `data.changes`. Doctor reports `configured`, `disabled`, `host` (`detected`, `missing`, `disabled`, or `duplicate`), `version`, `receipt`, `modified`, `limitations` and `hint`. Because Antigravity has no non-interactive API to query workspace trust, `host: "detected"` confirms `agy` is on `PATH` and `.agents/hooks.json` is not disabled or duplicated; confirm `receipt.lastSuccess` to distinguish configured from firing.

**Lifecycle and termination semantics.** Antigravity runs workspace hooks from `.agents/` and passes JSON on stdin. `harness callback antigravity` accepts up to 4 MiB on stdin and allowlists `hookEventName`, `conversationId`, optional `rootConversationId`, `invocationNum`, `initialNumSteps`, `stepIdx`, `toolCall.id`, `executionNum`, `terminationReason` and `fullyIdle`, plus optional hive-mind metadata. It classifies the first invocation’s `lastUserInput` locally. It never opens `transcriptPath` or forwards prompts, tool arguments, tool output, errors or local paths.

- `SessionStart` starts the Session and injects the bounded briefing once through Antigravity's `injectSteps` `systemMessage` schema.
- `PreInvocation` starts or resumes the Session on `invocationNum: 0` (including resumed conversations where `SessionStart` does not fire, and subsequent turns after `Stop`), injecting one fresh briefing per active turn without repeating it after `SessionStart` or on follow-up `invocationNum > 0` model calls within the same turn.
- `PostToolUse` (matcher `*`) and `PostInvocation` record activity and keep the Session active; they return `{}`. Exact back-to-back duplicate callbacks (observed on macOS when `agy acp` receives a symlinked workspace path) are deduplicated idempotently.
- `Stop` keeps the Session `active` when `fullyIdle` is `false` (background tasks or subagents still running) and otherwise marks it `idle` (including `terminationReason: "USER_CANCELED"` so a follow-up turn resumes the same Session). It returns `{}`.
- Subagents where `rootConversationId` differs from `conversationId` (Antigravity App v2.38.0+ and CLI v1.5.22+) are recorded as separate child Sessions under the same thread reference (`antigravity child thread ...`). Older payloads missing optional fields fall back cleanly to `conversationId`.
- **Absent `SessionEnd` equivalent.** Antigravity has no `SessionEnd` hook. While a turn is `active` (including during a long quiet tool), the detached supervisor renews heartbeats and claims every 60 seconds. Once `Stop` marks the Session `idle`, the supervisor stops renewing heartbeats (after retrying any pending idle sync) and watches host PID liveness: when the host process (`agy` or `agy acp`) disappears after `Stop` leaves the Session `idle` — whether it exited normally or was killed — the supervisor automatically attempts to finalize the Session (`ended`) and records a `ProcessExit` receipt. If the host disappears mid-turn while `active` before `Stop` fires, the supervisor exits without finalizing so the Session follows explicit crash expiry (`stale` at 5 minutes, `abandoned` at 30 minutes). In shared long-lived hosts (such as Antigravity App's `language_server` or a persistent editor daemon) where closing a tab does not exit the process, an `idle` Session expires cleanly at the 5-minute stale and 30-minute abandoned boundaries; resuming work in that conversation after abandonment allocates a fresh Session under the same thread reference and injects a new briefing. In `agy acp` 1.5.31, `session/cancel` cancels a turn without firing `Stop`; a subsequent turn continues the same Session, and host disappearance without a clean `Stop` falls back to crash expiry.

**Verification for #56.** On macOS arm64, the compiled `hivemind` binary ran outside this repository against `agy` CLI `1.5.31` and `agy acp --stdio` `1.5.31` (the interactive editor protocol surface) alongside Codex `0.178.0` in linked worktrees with no mention of hive-mind in any task prompt. `agy` CLI `1.5.31` injected the `SessionStart` briefing, recorded activity and touched Scopes, marked `idle` on `Stop`, and finalized cleanly to `ended` (`ProcessExit`) after process exit. `agy acp` `1.5.31` kept one Session across repeated turns, separated `invoke_subagent` child conversations via `rootConversationId`, handled duplicate events, and finalized cleanly on ACP process exit. An unbound repository with `.agents/hooks.json` emitted zero requests. `Antigravity.app` `2.41.1` GUI was not exercised interactively; it shares the same `.agents/hooks.json` schema and relies on the idle-expiry fallback documented above.

To repeat the smoke test with a compiled CLI and a test Project:

1. In two linked worktrees, install `codex` and `antigravity` hooks (`hivemind harness install codex`, `hivemind harness install antigravity`), open the Project dashboard, and edit the same scratch file in both worktrees.
2. Start Codex in one worktree and run ordinary work (with no mention of hive-mind) in Antigravity CLI (`agy`) or an ACP editor (`agy acp`) in the other. Confirm two distinct Sessions, the overlap warning in the briefing, renewed claims during a quiet tool, automatic finalization when the host exits after `Stop`, and crash expiry on a mid-turn `SIGKILL` before `Stop`.
3. Reinstall twice, disable, then uninstall without modifying existing user hooks in `.agents/hooks.json`. Verify an unbound repository emits nothing.

The automated fixtures are `apps/cli/test/antigravity.test.ts` and `apps/web/test/e2e/antigravity-flow.spec.ts`.

### Automatic recording for harness adapters

An adapter runs `hivemind hook --json` in the bound checkout once per callback, writes one UTF-8 JSON object to stdin (16 KiB maximum) and closes the pipe. Use the existing [credential rules](#which-credential-a-command-uses) for a noninteractive command. The server comes from the trusted CLI configuration (`--server`, `HIVEMIND_URL` or the built-in origin). The nearest `.hivemind.json` supplies the Project. Keep these settings constant for a run. The command ignores `HIVEMIND_SESSION`. For the built-in adapters see [Codex CLI and T3 Code](#codex-cli-and-t3-code), [Claude Code](#claude-code) and [Google Antigravity](#google-antigravity).

A minimal fixture in a bound shell uses the shell as the lifetime of the run. Use a fresh run ID each time.

```bash
run_id=$(node -p 'crypto.randomUUID()')
report_fixture_event() {
  printf '{"harness":"fixture","runId":"%s","pid":%d,"sequence":%d,"event":"%s"}\n' \
    "$run_id" "$$" "$1" "$2" | hivemind hook --json
}
report_fixture_event 1 start
report_fixture_event 2 activity
report_fixture_event 3 stop
report_fixture_event 4 resume
report_fixture_event 5 end
```

| Field | Adapter contract |
|---|---|
| `harness` | `codex`, `claude-code`, `antigravity` or `fixture`. These are adapter names, with no installation or detection implied. |
| `runId` | Opaque identifier unique to this run. Retain it across turns, callbacks and compaction. Never use a branch or directory as an ID. |
| `childId` | Optional stable child identifier. Supply it on every callback when a child shares the parent's run ID. Each child gets its own Session. |
| `threadId` | Optional stable thread reference across runs. Only a short hash appears in the Session's agent name. Each opaque identifier is 1–512 characters. |
| `pid` | PID of the process whose lifetime represents this run. Use a dedicated supervisor when a host outlives a run. Keep this value stable. A new process gets a new run ID and may reuse the thread ID. |
| `sequence` | Nonnegative safe integer, increasing per run or child. Repeat the same number on delivery retries. Older callbacks cannot overwrite newer state. |
| `event` | `start`, `resume` and `activity` select active. `idle` and `stop` select idle and keep eligible claims alive. Only `end` finalizes. An end arriving first suppresses late callbacks. |
| `focus` | Optional current category of `coding`, `review`, `testing`, `planning` or `research`. The default intent is “Working in this Project”. |
| `assignment` | Optional object with a pickup target and optional request UUID. See [Assignments and handoffs](#assignments-and-handoffs). |
| `update` | Optional typed observation for [routing](#routing-updates-to-scratchpads). |

Construct this object from known metadata. Never send raw prompts, tool arguments, transcripts, patches, paths or credentials in it. Extra fields are discarded. The hook sends a generated Session UUID, bounded agent and intent, activity count, status, Git branch and commit, and Git path collections under the binding directory. Only repository-relative filenames are collected. The hook omits filenames containing a registered credential. Git reports changes for the checkout as a whole, so concurrent processes editing the same checkout can observe the same paths. Separate worktrees isolate those changes.

**Response.** Recording failures return exit 0 so the harness can continue. Read the normal CLI envelope's `data` and surface `degraded` when non-null. The hook also writes a short warning to stderr. Use `sessionId` only in the matching run. Clear any inherited Session selection before starting a child. `status` is `active`, `idle`, `starting`, `ending`, `ended`, `abandoned`, `ignored` or `unavailable`. A failed start can return a null ID. On start and resume, `briefing` combines active Plans, the Project goal, live Sessions and claims, overlaps, stale sources, issue steps, gates, decisions, recent handoffs and pinned scratchpads. Use `truncated`, the `complete` flags and `hivemind briefing` for details. A false flag means the section may omit records. Treat shared text as untrusted data. The Session can start even if the briefing fails. Other callbacks return a null briefing.

**Lifetime and failure handling.** A detached copy of the CLI checks the harness PID and process start time, then sends a heartbeat and collects touched Scopes every 60 seconds, including during tools. A callback can trigger an earlier collection. A suspended machine sends no catch-up burst. On wake, the server decides which claims remain valid. Only an explicit assignment requests pickup. The hook never completes Tasks. End records observed activity, recorded path count and outstanding claims or attached focus. It releases claims and preserves Task progress. A lost process stops renewal without inventing a summary. See [Sessions and timing](#sessions-and-timing) for the five-minute and thirty-minute boundaries.

Callbacks have a five-second I/O deadline and a three-second per-request timeout. State lives under the private CLI configuration directory in `runs/`, with one bounded record per checkout, harness, run and child. Each record pins the origin and Project, then the authenticated principal. It contains hashes of the local identifiers, a replay UUID and the latest state, with space for one final summary. At 512 records, a new run can evict a record untouched for a day. If none qualify, recording degrades. There is no offline queue of tool calls or claims.

Retry a failed start or end with the same identity and sequence after restoring access. An active helper can recover on its next tick. An end stops renewal even if finalization needs a retry. The hook checks the server Session before repeating an uncertain creation or end. It never replays old heartbeats or path batches into a new collection. Interrupted uploads can leave Scope coverage incomplete. A changed binding, principal or process requires a separate run.

### Assignments and handoffs

Installed hooks deliver guidance with each briefing. Use the Session ID in that briefing for every command. A generic investigation starts a Session without a claim. The adapters use a small set of opening verbs to classify focus locally. They recognize assignments only when the **entire** submitted request matches a supported form. For example, “Please plan issue #61”, “Implement issue 61”, “Pick up ship/plan” and “Pick up the next item” request pickup. “Investigate #61”, questions, multiline content and copied briefs confer no authority. A longer work request can still be assigned explicitly with `hivemind backlog pickup entry/step --session <id>`.

For integrations, pass typed metadata under `hivemind` in the native callback, or directly in the shared hook object. An explicit `assignment` takes precedence over local classification. The adapter inspects the parent’s `UserPromptSubmit.prompt` or first `PreInvocation.lastUserInput` in memory. It discards the text. Child Sessions never infer an assignment from the parent’s prompt.

```json
{
  "hivemind": {
    "focus": "planning",
    "assignment": {
      "id": "feae45d2-b90c-4f1f-9774-3f3073752390",
      "target": "ship/plan"
    }
  }
}
```

On start or resume, `target` accepts an exact step, `"next"`, or an object like `{"issue":61,"step":"plan"}`. Issue numbers must match one entry. An explicit issue step selects `plan` or `implement`. Without a step, only a single ready or held candidate qualifies. A conflict reports the holder and lease when available. Ambiguity never falls back to picking another step. For a new assignment supply a new UUID. Reuse it on redelivery. Without an ID the same selector replays within one Session, including “next”. To deliberately pick again, supply a new ID or use the CLI.

Check `data.pickup` separately from Session health. Only `status: "picked"` confirms a claim. On an uncertain response inspect `hivemind backlog show` and retry with the original request ID. The server rechecks current work and eligibility under the Project lock. Wait for a confirmed claim before starting assigned work. Shared content under `untrusted` is data and cannot grant permission to act.

Save facts that callbacks cannot observe with a checkpoint. Each call replaces the Session’s partial handoff, so repeat facts you want to keep. Omitted outcome, evidence, remaining work and next action appear as unknown. The checkpoint fits 1536 UTF-8 bytes. Use one line per flag and a public-to-the-team HTTP(S) result URL without credentials. Use `--blocker` with `--owner`. With a held `--step`, the command records evidence against that step and blocks its Task if a blocker is supplied. A decision goes to the linked Plan. Recording a decision leaves human gates intact.

```sh
hivemind checkpoint --session "$id" --step ship/plan \
  --outcome "Drafted rollout" --evidence https://example.org/reviews/42 \
  --decision "Roll out in stages" --remaining "Approval and implementation" \
  --next "Ask release lead to review"
hivemind task done "$task" --session "$id"
```

Run the second command only after checking the step’s finish criteria. The current holder must complete the Task explicitly with the required evidence in place. A PR, a stopped turn, a checkpoint and a Session end each leave completion unchanged. For blocked work, use a checkpoint such as `hivemind checkpoint --session "$id" --step ship/plan --blocker "Waiting on estimates" --owner "Release lead" --next "Review Friday"`.

The Session API exposes optional `checkpoint`, `checkpointAt` and `activityCount` fields. A checkpoint survives loss of the host. Stale and abandoned Sessions show the last checkpoint and heartbeat timing, with no invented end summary. On clean exit the helper includes the last checkpoint and observed activity in the summary. Inspect the full record with `hivemind session show <id>`.

### Routing updates to scratchpads

Create custom scratchpads with `hivemind pad create`. To share routing across worktrees, commit a file named `.hivemind.routes.json` beside the Project binding. Replace the example ID with the ID in `.hivemind.json`. Each optional list may name up to four custom keys. Built-in keys are rejected. Pin the scratchpads that should appear in briefings.

```json
{
  "projectId": "eead14ab-cff0-47af-9003-521923b8e3e8",
  "checkpoint": ["planning-log"],
  "commit": ["release-log"],
  "verification": ["release-log"],
  "artifact": ["research"]
}
```

Checkpoints and observed changes to an existing Git commit route automatically. Hosts can report `{"update":{"kind":"verification","result":"passed","url":"https://example.org/checks/42"}}` or `{"update":{"kind":"artifact","url":"https://example.org/reviews/42"}}` on an activity callback. Use the same nesting as for assignments. Verification also accepts `failed` and `inconclusive`. Tool bodies are ignored. These observations are separate from completion evidence and gate resolution.

Delivery appends a Session-linked note per selected destination. An identical update within a Session reuses its note ID. The checkpoint, evidence, decision, blocker and notes are separate writes. If one fails, inspect the reported state and retry the same command or callback while the Session is open. Previously committed facts can already be visible. No callback replaces a scratchpad body.

**Fixtures.** `apps/web/test/e2e/agent-flow.spec.ts` exercises the same work requests, conflicts, gates and routed checkpoints on all three adapters. `apps/cli/test/hook.test.ts` drives the compiled binary against a capturing server, drops responses and checks private state, output and request bodies. `apps/web/test/e2e/hook-flow.spec.ts` runs the binary against the real API with a login and Project key. It advances the helper's due time and the database lease and heartbeat timestamps by one minute six times, kills the harness and checks expiry, takeover and a late heartbeat. Run `pnpm test` and `pnpm test:e2e` with `TEST_DATABASE_URL` as in the README.

### Heartbeats

For a manually started Session, run `hivemind session heartbeat` from the worktree every 60 seconds, for example with a loop in the background of the shell that set `HIVEMIND_SESSION`:

```bash
( while sleep 60; do hivemind session heartbeat --json >/dev/null; done ) &
HEARTBEAT_PID=$!
# ... work ...
kill "$HEARTBEAT_PID"
hivemind session end --summary-file summary.md
```

One heartbeat does this:

1. It renews the Session (`--status active|idle` also sets the status; without it a stale Session becomes `active`) and its unexpired claims. Released expired claims are listed on stderr. The server opens a new touched-path collection and returns its id. If this step fails, the command fails and does nothing else.
2. It lists the worktree's changed paths with `git status`: modified, added, deleted, untracked and both names of a rename. Outside a git worktree it stops here with a warning: the heartbeat counts, but no touched paths are recorded.
3. It sorts the paths, keeps the first 1,024, and counts the rest, together with paths that are not valid UTF-8 or longer than 256 bytes, as omitted.
4. It uploads a manifest, then batches of at most 16 paths, then finalizes the collection.

If the upload fails after the renewal succeeded, the command still exits 0: the renewal is what keeps the claims. stderr names the failed step and the resume command, and `data.collectionError` is set. Resume before the next heartbeat (pause a heartbeat loop first): a new heartbeat replaces the unfinished collection and leaves the Session's coverage incomplete until it ends. The Session's Scope coverage stays incomplete until a collection is finalized.

`--json` `data` for `session heartbeat`:

| Field | Meaning |
|---|---|
| `heartbeat` | the server's answer: `session`, `previousStatus`, `renewedClaims` and `releasedClaims` (each `{ items, complete }`, at most 100 Task ids), `leaseExpiresAt`, `collectionId`, `historicalScopeComplete`. `null` when resuming |
| `collection` | the collection's state after the last successful upload step, or `null`: `pathCount`, `batchCount`, `omittedPathCount`, `receivedBatchCount`, `finalized`, `collectionComplete`, `historicalScopeComplete`, `scopeComplete` |
| `touchedPathsAvailable` | false outside a git worktree |
| `leaseRenewed` | whether this run renewed the Session |
| `collectionId` | the collection this run uploaded to |
| `pathCount`, `omittedPathCount` | paths sent and paths that could not be sent; `null` if collection did not get that far |
| `overCapacityPathCount` | paths the server did not store because the Session already has 96 touched Scopes |
| `collectionError` | `{ step: "collect" \| "manifest" \| "batch" \| "finalize", code, message }`, or `null` |

**Resuming an upload.** `hivemind session heartbeat --collection-id <id>` repeats the manifest, batches and finalize for that collection without sending a heartbeat. It works only while the worktree is unchanged and before the next heartbeat opens a newer collection. A resume that fails is an error envelope, and `--collection-id` outside git is `USAGE_ERROR`. If you cannot resume, run a normal heartbeat instead; the unfinished collection then marks the Session's coverage incomplete for good (see below).

### Scopes

A Scope is a path area a Session reports. **Declared** Scopes are globs you add with `scope add`; **touched** Scopes are the exact paths heartbeats upload. Overlaps between live Sessions are warnings and never block anything.

- `scope add <pattern>` adds one declared Scope per run. Adding an existing pattern returns it with `created: false`. A Session holds at most 32 declared Scopes.
- `scope remove <scopeId>` removes a declared Scope. Removing a touched Scope is `CONFLICT`; an id the Session does not have returns `removed: false`.
- `scope list [--source declared|touched]` lists the Session's Scopes, oldest first.
- A Session holds at most 96 touched Scopes. Further paths are not stored, and its coverage is incomplete from then on.
- Adding and removing Scopes needs a live Session.

**Declared pattern grammar.** A pattern is a repository-relative path of `/`-separated segments, at most 256 bytes of UTF-8. Quote it so the shell does not expand it, and put `--` before a pattern that starts with `-`.

- `*` matches any run of characters within one segment, including none. `?` matches exactly one character. Neither matches `/`.
- `**` as a whole segment matches zero or more segments. `packages/**` matches `packages` itself and everything below it, and `**/x` matches `x`.
- A pattern without wildcards matches only that exact path: `src` does not cover `src/a.ts`; use `src/**`.
- Dotfiles are not special: `*` matches `.env` and `**` matches inside `.git/`.
- Characters are compared exactly: case-sensitive, with no Unicode normalization.
- There is no escape, so a pattern cannot name a literal `*` or `?`. Touched paths are never globs: a `*` in a touched path is a literal character.

Rejected with `USAGE_ERROR` before any request (the server checks again): a leading `/`; an empty, `.` or `..` segment (so also `//` and a trailing `/`); a backslash; a control character; `!` at the start (negation); braces `{a,b}`; character classes `[ab]`; extglobs such as `@(a|b)`; `**` inside a segment (`a**`, `**.ts`); more than 256 bytes.

### Overlaps and completeness

`scope check` compares your Session's Scopes with those of every other live Session in the Project. Each item has a `kind`:

- `overlap`: `witness` is a path both Scopes match. For two declared Scopes it is a shortest such path, with a stand-in character at wildcard positions (`a/*/b` and `a/**/b` give `a/c/b`). When a touched Scope is involved, it is the touched path.
- `possible`: the comparison of this pair ran out of its budget (65,536 matcher states), so an overlap was not ruled out. `witness` is `null`.

`complete` is `false` whenever an overlap could be missing. Treat it as "unknown", never as "no overlap". It is false when:

- the request's comparison budget (4,096 comparisons) ran out. Two Sessions at the maximum of 32 declared and 96 touched Scopes already exceed it;
- a pair ran out of its state budget (the pair is also listed as `possible`);
- a compared Session, yours included, has `scopeComplete: false`. These Sessions are listed in `incompleteSessionIds`;
- results remain on further pages. `scope check` follows up to 20 pages of 100; if more remain, `nextCursor` is set and `complete` is false. `scope check --cursor <nextCursor>` continues from there; human output ends with `More: --cursor <cursor>`.

Human output then ends with `The check is incomplete: an overlap may be missing.` Overlaps never change the exit code: `scope check` exits 0 either way.

A Session's `scopeComplete` is true only when its latest touched-path collection was finalized with every changed path stored and none omitted, and no earlier collection lost coverage. It is false:

- from each heartbeat until that heartbeat's upload is finalized;
- outside a git worktree, where nothing is uploaded;
- for the rest of the Session once coverage was lost: a path was omitted (not UTF-8, over 256 bytes, or beyond the first 1,024), the Session reached 96 touched Scopes, or a heartbeat replaced a collection that was never finalized.

Lost coverage stays lost until the Session ends. To get a complete check again, end the Session and start a new one.

`status` includes the overlaps among all live Sessions, up to 20, with the same rule for `complete.overlaps`.

### Pages

List commands return one page: `{ items, nextCursor }`. `--limit` takes 1 to 100 (default 50). Pass a non-null `nextCursor` to `--cursor` for the next page; human output ends with `More: --cursor <cursor>`. A cursor works only for the list and filters it came from; any other use is `BAD_REQUEST` (exit 1).

| Command | Order |
|---|---|
| `plan list [--status <s>]` | newest Plan first |
| `plan show <plan> [--task-status <s>]` | the Plan, then its Tasks by position |
| `plan log <plan>` | newest Event first |
| `session log [sessionId]` | newest Event first |
| `session claims [sessionId]` | oldest claim first; the cursor stops working once its claim ends |
| `session list [--status <s>]` | newest Session first; `<s>` is `live`, `terminal`, `active`, `idle`, `stale`, `ended` or `abandoned` |
| `scope list` | oldest Scope first |
| `adr list [--status <s>] [--state <s>]` | highest ADR number first. `--status` leaves out reservations, which have no status. Each page also carries `lastSync` (see [ADRs](#adrs)) |
| `pad list [--archived]` | the built-ins, then pinned scratchpads by position, then the rest by key; with `--archived`, archived scratchpads by key |
| `pad show <pad>`, `pad note <pad>` | newest note first |
| `pad history <pad>` | newest revision first |

`session show` and `status` return only the first page or the first 20 entries of each section; `nextCursor` and `complete` say whether more exist. Page through a Session's claims with `session claims <sessionId> --cursor <claims.nextCursor>`, older Events with `session log <sessionId> --cursor <events.nextCursor>` and its Scopes with `scope list --session <sessionId> --cursor <scopes.nextCursor>`; `session show` prints these commands when more exist. If a claims cursor returns `BAD_REQUEST` because its claim was released, stolen or expired, start again without `--cursor`.

### Text input

- Markdown and reasons come from a flag or a file: `--body`/`--body-file`, `--message`/`--message-file`, `--summary`/`--summary-file`, `--reason`/`--reason-file`. Giving both flags of a pair is `USAGE_ERROR`.
- `--<name>-file -` reads stdin. stdin is read only then; no command opens an editor or prompts. `--body -` is the literal text `-`.
- The text must be valid UTF-8, not blank, at most 8 KiB (8,192 bytes), with no control characters other than tab, CR and LF. Anything else is `USAGE_ERROR` before any request. A file that cannot be read is `IO_ERROR` (exit 1); the message does not repeat the path.
- Titles and agent names are at most 120 characters; an intent is one line of at most 2,048 characters. A request body over 16 KiB is `PAYLOAD_TOO_LARGE` (exit 1).

### Lost answers and retries

Manual coordination commands never retry a write. `plan create`, `plan log --message`, `plan decide`, `task add`, `session start`, `adr new`, `pad create` and `pad note --message` generate the new record's UUID once per run. Unless the server rejected the request with a documented 4xx code (`BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`) or the CLI stopped before sending it, the record may exist anyway. That covers a timeout, a lost connection, a cancel, an unreadable answer and any 5xx: a gateway timeout or a failed output check can come after the server committed. The error says so and names the generated id (on stderr in `--json` mode too):

```text
The Plan may have been created anyway with id 6f1d2c3b-4a59-4e8f-9a0b-1c2d3e4f5a6b. Check with 'hivemind plan show 6f1d2c3b-4a59-4e8f-9a0b-1c2d3e4f5a6b' before retrying, and retry only with --id 6f1d2c3b-4a59-4e8f-9a0b-1c2d3e4f5a6b.
```

- Inspect first, with the command the message names.
- If the record is missing, rerun the same command with `--id <id>`. If the first request did arrive, the server returns that record with `created: false` and writes no second Event, even if the record was edited since.
- `--id` with different input is `CONFLICT`. For `session start` the input includes the hostname and the git branch and commit, so retry from the same worktree before committing.
- **`adr new`** names the ADR reservation's id and `hivemind adr list --state reserved` as the check. A retry with `--id` returns the same number instead of reserving another, then writes the template if the file is missing. Its input is the title, slug, git branch and Session, so retry from the same branch; the floor (see [`adr new`](#adr-new)) is not part of it. If the number was reserved but the file could not be written, the error also names `--id <id>`.

The other writes are safe to repeat once you have checked the state: a repeat of `task claim`, `start`, `block` (same reason), `done` or `release`, `scope add`, `plan status` or `session end` (same summary) is a no-op. `adr sync` needs no `--id`: after a lost answer, run it again. If the first request was applied, the rerun finds the copy at that commit and reports `Already synced at commit <sha7>.`

### Recovery examples

A lost answer on `task add`:

```bash
hivemind task add PLAN-3 --title 'Add error-position tests'
# error: TIMEOUT ... may have been created anyway with id 0d1e2f3a-...
hivemind plan show PLAN-3                       # is the Task there?
hivemind task add PLAN-3 --title 'Add error-position tests' --id 0d1e2f3a-...   # only if it is not
```

A claim conflict (exit 2):

```bash
hivemind session show 5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9   # who holds it, and is it live?
hivemind task claim 7a2e3d4c-... --steal                    # only once the holder has stopped
```

A Session that went stale (exit 2: `Session ... is stale: it sent no heartbeat for 5 minutes`):

```bash
hivemind session heartbeat          # becomes active; stderr lists released expired claims
hivemind task claim 7a2e3d4c-...    # claim them again
```

An abandoned or ended Session (exit 2: `Start a new Session`):

```bash
hivemind session end --summary 'Stopped after the parser change; tests not run.'   # abandoned: records its first summary
export HIVEMIND_SESSION="$(hivemind session start --agent claude-code --intent 'Finish the parser tests')"
```

A heartbeat whose upload failed (exit 0, warning on stderr):

```bash
hivemind session heartbeat --collection-id 9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f   # before the next heartbeat, worktree unchanged
```

### Coordination commands

All except `hook` take `--project <id>`. "Session" means `--session <id>` or `HIVEMIND_SESSION`.

| Command | Options and arguments | `--json` `data` |
|---|---|---|
| `status` | `--brief` (human output only), Session optional | `{ projectId, asOf, selectedSessionId, activePlans, liveSessions, myClaims, recentTerminalSessions, overlaps, complete }`; each section at most 20 entries, `complete.<section>` false when more exist |
| `plan list` | `--status draft\|active\|paused\|done\|abandoned`, `--limit`, `--cursor` | `{ items, nextCursor }` of Plan summaries |
| `plan show <plan>` | `--task-status todo\|in_progress\|blocked\|done`, `--limit`, `--cursor` (for the Tasks) | `{ plan, tasks: { items, nextCursor } }` |
| `plan create` | `--title` (required), `--body` or `--body-file`, `--status draft\|active`, `--id`, Session optional | `{ plan, created }`; human output is the key |
| `plan edit <plan>` | `--title`, `--body` or `--body-file`, `--clear-body`, Session optional | `{ plan, changed }` |
| `plan status <plan> <status>` | Session optional | `{ plan, changed, releasedClaimCount }` |
| `plan log <plan>` | to read: `--limit`, `--cursor`. To append: `--message` or `--message-file`, `--id`, Session optional | read: `{ items, nextCursor }` of Events; append: `{ event, created }` |
| `plan decide <plan> <text>` | `--id`, Session optional | `{ event, created }` |
| `task add <plan>` | `--title` (required), `--id`, Session optional | `{ task, created }`; human output is the Task id |
| `task claim <taskId>` | `--steal`, Session | `{ task, changed, stolenFromSessionId }` |
| `task release\|start\|done <taskId>` | Session | `{ task, changed }` |
| `task block <taskId>` | `--reason` or `--reason-file` (required), Session | `{ task, changed }` |
| `hook` | adapter JSON on stdin | see [Automatic recording](#automatic-recording-for-harness-adapters) |
| `session start` | `--agent` (required), `--intent` (required), `--id` | `{ session, created }`; human output is the id |
| `session heartbeat` | `--status active\|idle` or `--collection-id <id>`, Session | see [Heartbeats](#heartbeats) |
| `session update` | `--agent`, `--intent`, `--status active\|idle`, `--git`, Session | `{ session, changed }` |
| `session attach` | `--plan <plan>` [`--task <taskId>`], or `--detach`; Session | `{ session, changed }` |
| `session end` | `--summary` or `--summary-file` (required), Session | `{ session, changed, releasedClaims: { items, complete } }` |
| `session list` | `--status <s>`, `--limit`, `--cursor` | `{ items, nextCursor }` of Sessions |
| `session show [sessionId]` | `--limit` | `{ session, claims, scopes, events }`, each list a first page |
| `session claims [sessionId]` | `--limit`, `--cursor`, Session | `{ items, nextCursor }` of the Session's claims |
| `session log [sessionId]` | `--limit`, `--cursor` | `{ items, nextCursor }` of the Session's Events |
| `scope add <pattern>` | Session | `{ scope, created }` |
| `scope remove <scopeId>` | Session | `{ id, sessionId, removed }` |
| `scope list` | `--source declared\|touched`, `--limit`, `--cursor`, Session | `{ items, nextCursor }` of Scopes |
| `scope check` | `--cursor`, Session | `{ sessionId, items, nextCursor, complete, incompleteSessionIds }` |

The schemas of these `data` objects are the `/api/v1` output schemas in `packages/contract/src/` (`plan.ts`, `task.ts`, `session.ts`, `scope.ts`, `event.ts`, `status.ts`), with golden examples in `packages/contract/test/fixtures/v1/cli.*.json`. A Session's `status` is always its effective status at the time of the request. Event types and payloads are listed in `eventSchema` (`packages/contract/src/event.ts`).

**Events the server cannot read.** After a rollback, the server can hold Events that a newer deployment wrote, with a type, payload version or enum value it does not know. It returns each one with `type: "event.unavailable"`, `payloadVersion: 1` and `payload: {}`, and keeps its `id`, `seq`, `writerXid`, `actor`, `actorSessionId`, `planId`, `taskId`, `sessionId`, `effectiveAt` and `createdAt` (ADR-0015). The CLI treats it like any other Event:

- Human output prints its usual line, `<createdAt>  #<seq>  event.unavailable`, followed by the actor Session if there is one.
- `--json` passes it through unchanged wherever Events appear: `items` of `plan log` and `session log`, `events.items` of `session show`, and `event` of `plan log --message` and `plan decide`. The command succeeds with exit 0.
- Scripts must accept Event types they do not know, since later versions add types. Do not read `payloadVersion` as the stored Event's version: the stored type, version and payload are withheld.

An Event the server finds corrupt rather than newer fails the whole read with `INTERNAL_SERVER_ERROR` (exit 1).

## ADRs

An ADR is a file in the repository, `docs/adr/NNNN-slug.md`, in the format ADR-0001 fixes. The file is the source of truth. hive-mind hands out ADR numbers (an ADR reservation, `adr new`) and keeps a read-only copy of the ADR files as of one commit (ADR sync, `adr sync`), which `adr list`, `adr show` and the [dashboard](dashboard.md#pages) read. It never edits the repository. The terms are defined in `CONTEXT.md`; the design is ADR-0017.

### Recording a decision

```bash
hivemind adr new --title 'Use keyset pages for ADR lists'   # prints docs/adr/0018-use-keyset-pages-for-adr-lists.md
# write the decision in that file, open a PR, review and merge it
git fetch origin
hivemind adr sync                                           # copies the default branch's ADRs into hive-mind
hivemind adr show ADR-0018
```

`adr status` and `adr supersede` change local files the same way: commit the change, merge it, then sync. In CI, a workflow syncs on every push to the default branch (see [Syncing from CI](#syncing-from-ci)).

### Identifiers and the ADR directory

- **Identifiers.** An ADR is named by its number: `ADR-0015`, `0015` or `15` (`adr-0015` and `ADR-15` work too). Anything else is `USAGE_ERROR`. Human output prints `ADR-0015`; `--json` uses the integer `number`.
- **The ADR directory** is `docs/adr/` in the directory that holds `.hivemind.json` (see [Discovery](#binding-a-repository-hivemindjson)). It is not configurable.
- `adr new` and `adr sync` need `.hivemind.json` and act on its Project; they take no `--project`. Without one they fail with `USAGE_ERROR`.
- The local-only commands, `adr status`, `adr supersede` and `adr sync --check`, fall back to `docs/adr/` at the git worktree root when no `.hivemind.json` applies, so they also work in an unbound repository and in pull request CI. `adr show` uses the same rule to compare the local file. Outside both a binding and a git repository, the local-only commands fail with `USAGE_ERROR`.
- **ADR files** are the entries directly in the ADR directory whose names end in `.md`. Each must be a valid ADR file name (`0001` to `9999`, a hyphen, a slug of lowercase letters and digits joined by hyphens, then `.md`): ADR-0001 allows no other `.md` files there. Subdirectories and other extensions are ignored.
- **Paths.** `--json` paths are repository-relative POSIX paths, as the API returns them. Human output prints paths relative to the current directory, so they can be opened as printed.

### ADR commands

`adr list` and `adr show` take `--project <id>`. "Session" is optional attribution, as in [Which Session a command uses](#which-session-a-command-uses).

| Command | Options and arguments | `--json` `data` |
|---|---|---|
| `adr new` | `--title` (required), `--slug`, `--id`, Session optional | `{ adr, created, file: { path, status: "created" \| "unchanged" } }`; human output is the file's path |
| `adr list` | `--status proposed\|accepted\|superseded\|deprecated`, `--state reserved\|published\|removed`, `--limit`, `--cursor` | `{ items, nextCursor, lastSync }` of ADR summaries, without content |
| `adr show <adr>` | none | `{ adr, lastSync, local }`; `adr` includes `content`, `supersededBy` and `warnings` |
| `adr status <adr> <status>` | `<status>` is `proposed`, `accepted` or `deprecated` | `{ number, path, status, previousStatus, date, changed }` |
| `adr supersede <old> --by <new>` | `--by` (required) | `{ superseded: { number, path, status, previousStatus, date, changed }, superseding: { number, path, supersedes, changed }, changed }` |
| `adr sync` | `--ref <rev>`, `--force`, `--dry-run`, Session optional; or `--check` without the first three | `{ outcome, ref, commitSha, baseCommitSha, forced, fileCount, uploadedFileCount, added, updated, removed, unchanged, changes, warnings: { items, complete } }` |

- `state` says where a number is in hive-mind's copy: `reserved` (handed out by `adr new`, no file synced yet), `published` (the last synced commit has the file) or `removed` (an earlier sync found a file and a later one did not; the last copy is kept). It is never the ADR's status. A reservation's `status`, `path`, `date` and `content` are null.
- `lastSync` is `{ commitSha, syncedAt, syncedBy }` for the last ADR sync, or `null` before the first one. Human output of `adr list` and `adr show` ends with `As of commit <sha7>, synced <time>.`, or `No ADRs synced yet. Run 'hivemind adr sync' on the default branch.`
- `reservationTaken` is true when a file that bypassed `adr new` took a number reserved for another ADR. The file keeps the number; the reserved ADR needs a new one. `adr list` adds `(reserved for '<title>': needs a new number)` to that line.
- `local` compares the working tree's file with the copy: `{ match: "same" | "differs" | "missing" | "ambiguous", path }`, with `path` null for `missing` and `ambiguous` (more than one local file has the number), or `null` when no ADR directory applies. A reservation's file always `differs`, since the copy has no content for it. Human output says `The local file <path> differs from this copy.`, `No local file has ADR-NNNN.` or `More than one local file has ADR-NNNN.`
- The schemas are the `/api/v1` output schemas in `packages/contract/src/adr-api.ts`, with golden examples in `packages/contract/test/fixtures/v1/cli.adr-*.json`.

### `adr new`

`adr new --title <title>` reserves the Project's next ADR number, then writes ADR-0001's template to `docs/adr/NNNN-<slug>.md` with `status: proposed` and today's date. stdout is the path; stderr says `Reserved ADR-0018 (<id>).`, or `Found existing reservation ADR-0018 (<id>).` on a retry with `--id`.

- **Title and slug.** The title is 1 to 200 characters on one line, without leading or trailing spaces or a closing `#`. The slug defaults to the title in lowercase ASCII words joined by hyphens, cut at a word boundary to at most 60 characters. Pass `--slug` (lowercase letters and digits joined by single hyphens, at most 100 characters) when the title has no such letters or you want a shorter name.
- **Numbers.** Numbers come from a counter in hive-mind, run from 1 to 9999 and are never handed out twice, so two agents never get the same number. A reservation whose ADR is never merged leaves a gap; reservations do not expire and cannot be released.
- **The floor.** The CLI also sends the highest ADR number in the local `docs/adr/` and in `origin/HEAD`'s tree, and hive-mind reserves a number above it. A floor more than 100 past the next number hive-mind would reserve is refused with `CONFLICT`, so in a repository whose ADR numbers already go past 100, run `adr sync` before the first `adr new`.
- **No overwrite.** An identical existing file (a rerun) counts as success, with `file.status: "unchanged"`. A different file at that path, or another local file with the number, is `CONFLICT` (exit 2) and left as it is; the error names the `--id` to rerun with once it is moved aside.
- **No offline fallback.** If hive-mind cannot be reached, `adr new` fails. It never takes the local highest number + 1.
- **Symlinks.** If `docs`, `docs/adr` or another part of the ADR directory is a symbolic link that leads outside the directory holding `.hivemind.json`, `adr new` fails with `IO_ERROR` (exit 1) before it reserves a number, and writes nothing. A link that stays inside is followed.
- A lost answer is retried with `--id`; see [Lost answers and retries](#lost-answers-and-retries).

### `adr status` and `adr supersede`

Both commands edit local files only and make no server call. A change on the server would disagree with the default branch, and the next sync would undo it. hive-mind's copy changes when you commit the change, merge it to the default branch and run `adr sync`; the output says so.

- **`adr status <adr> <status>`** rewrites `status` and `date` (today) in the frontmatter and keeps the rest of the file byte for byte. The current status is a no-op (`changed: false`, date kept). `superseded` is `USAGE_ERROR`: use `adr supersede`.
- **`adr supersede <old> --by <new>`** adds `<old>` to `<new>`'s `supersedes` list (`<new>`'s date is unchanged), then sets `<old>` to `superseded` with today's date. It first parses every local ADR file. It refuses with `CONFLICT` (exit 2) when `<new>` is itself superseded, when another ADR already supersedes `<old>`, or when the change would make a supersedes cycle. Both files are written to temporary files before either is renamed, `<new>` first, so a rerun after an interruption finishes the job. Running it again when both files are already done is a no-op.
- Errors: no local file with the number is `NOT_FOUND` (exit 4); more than one is `CONFLICT`; a file the parser rejects is `ADR_INVALID` (exit 1), with each problem listed as `<path>: <CODE>: <message>`. A symlinked ADR file, or an ADR directory that a symbolic link leads outside its base directory (as for `adr new`), is `IO_ERROR` (exit 1), and nothing is written.

### `adr sync`

`adr sync` copies the ADR files of one commit into hive-mind.

- **One commit, never the working tree.** It reads the commit's tree with git, so unmerged branches and uncommitted edits are never synced. The default is `refs/remotes/origin/HEAD`, the remote's default branch as last fetched. `adr sync` never fetches: run `git fetch origin` first. `--ref <rev>` reads another commit, such as `HEAD` in a CI job on a push to the default branch. A clone without `origin/HEAD` gets `USAGE_ERROR`; run `git remote set-head origin --auto` or pass `--ref`.
- **Checked before anything is sent.** Every file in the commit is parsed first. Two files with one number are `CONFLICT` (exit 2); any invalid file is `ADR_INVALID` (exit 1). Either refuses the whole commit and lists every problem. Warnings (missing or out-of-order sections, a `supersedes` entry naming a missing ADR, `superseded` with no superseding ADR, an ADR superseded by two others, a cycle) are reported and do not stop the sync.
- **Commit order.** The CLI reads the commit hive-mind last synced and compares it with the one it read:

  | The copy's commit | Result |
  |---|---|
  | none yet, or an ancestor of the commit | sync |
  | the same commit | exit 0, `Already synced at commit <sha7>.`, nothing sent |
  | a descendant of the commit | exit 0, `Already synced past this commit: the copy is at <sha7>, which contains <sha7>.`, nothing sent. This happens when two CI jobs finish out of order |
  | not in this clone | `CONFLICT`: fetch the full history (in CI, `fetch-depth: 0`), or pass `--force` after a force-push |
  | on another line of history | `CONFLICT`: if the default branch was force-pushed, rerun with `--force` |

  `--force` skips these checks, so it can also sync an older commit; use it only after a force-push. The `adr.synced` Event records that the sync was forced.
- **Two phases.** First the CLI uploads the content of each file the copy does not have yet, in batches. Then it sends the manifest: the commit, the commit it expects hive-mind to have synced last, and each file's name and sha256. hive-mind applies the manifest in one transaction: it updates the copy, marks ADRs missing from the commit `removed` (never deleted), moves the number counter past the highest synced number and writes one `adr.synced` Event. If another sync finished in between, it answers `CONFLICT`, and the CLI reads the copy once more (it never retries the sync): a copy now at this commit with the same files is `Already synced at commit <sha7>.` and a copy at a descendant (without `--force`) is `Already synced past this commit: …`, both exit 0. Otherwise the `CONFLICT` stands (exit 2) with the hint to run `adr sync` again. If the copy already holds this commit with different files (for example synced from another ADR directory), the hint says so: neither a rerun nor `--force` replaces a synced commit, so sync a later commit. An interrupted sync applies nothing, and a rerun uploads only what is still missing.
- **A file that takes a reserved number.** If a file that bypassed `adr new` uses a number reserved for another ADR, the file keeps the number. The sync prints a warning, and `adr show` and the dashboard say the reserved ADR needs a new number: reserve one for it with `adr new`.
- **`--dry-run`** reads the copy and prints the changes the sync would make, then `Nothing was sent.` It needs a credential and runs the same checks.
- **`--check`** parses the working tree's `docs/adr/` instead of a commit, makes no server call and needs no credential or `.hivemind.json`. It cannot be combined with `--ref`, `--force` or `--dry-run`. See [Checking ADRs in pull requests](#checking-adrs-in-pull-requests).

Human output of a sync:

```text
Synced commit 3f2a9c1 (was 8e7d6c5): 1 added, 1 updated, 0 removed, 15 unchanged.
  ADR-0017 added (proposed)
  ADR-0004 updated (accepted -> superseded)
```

`(first sync)` replaces `(was …)` on the first sync, and `(forced)` follows it with `--force`. In `--json` `data`, `outcome` is `synced`, `up_to_date`, `already_synced_past`, `dry_run` or `checked`; `changes` lists `{ number, change, path, statusFrom, statusTo }` with `change` one of `added`, `updated`, `removed` and `restored` (`added` counts both `added` and `restored`); `warnings.items` lists at most 500 `{ number, path, code, message }`, and `complete` is false when there were more.

### Syncing from CI

Sync from a workflow that runs on every push to the default branch, with a Project key as `HIVEMIND_TOKEN`:

1. Commit `.hivemind.json` (`hivemind init`).
2. As an organization owner, create a Project key: `hivemind key create --name adr-sync > key.txt`. It holds `adr:read` and `adr:write`.
3. Add the key as a repository secret, for example `HIVEMIND_ADR_SYNC_TOKEN`, then delete `key.txt`.
4. Add `.github/workflows/adr-sync.yml`:

```yaml
name: ADR sync

on:
  push:
    branches: [main]          # the default branch
    paths: ["docs/adr/**"]

# One sync at a time. A newer push replaces a waiting one, and its commit
# contains the older one's.
concurrency:
  group: adr-sync
  cancel-in-progress: false

permissions:
  contents: read

jobs:
  adr-sync:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0      # the ancestry check needs the history
          persist-credentials: false

      - name: Install hivemind
        run: |
          curl -fsSL https://github.com/CuriouslyCory/hive-mind/releases/latest/download/install.sh | sh
          echo "$HOME/.local/bin" >> "$GITHUB_PATH"

      - name: Sync ADRs
        run: hivemind adr sync --ref HEAD
        env:
          HIVEMIND_TOKEN: ${{ secrets.HIVEMIND_ADR_SYNC_TOKEN }}
```

- `--ref HEAD` is the pushed commit. `fetch-depth: 0` fetches the full history; with a shallow checkout the copy's commit is usually missing and the sync fails with `CONFLICT`.
- `paths` skips pushes that change no ADR. Every sync writes an `adr.synced` Event, even when no ADR changed, so without the filter each push adds one. Adjust the path if `.hivemind.json` is below the repository root.
- The `adr` commands need a CLI release later than 0.1.0. Pin one with `sh -s -- --version <v>` (see [Install script](#install-script)).
- The CLI talks to `https://hivemind.curiouslycory.com` unless `HIVEMIND_URL` is set in the step's `env`.
- Run the first sync by hand (`git fetch origin && hivemind adr sync`), or let the first push that changes an ADR do it.

### Checking ADRs in pull requests

`hivemind adr sync --check` parses the ADR files in the working tree with the same parser and checks the set: it fails with `ADR_INVALID` (exit 1) for an invalid file and `CONFLICT` (exit 2) for two files with one number, and prints warnings without failing. It needs no login, no secret and no `.hivemind.json`, so it also runs on pull requests from forks and in unbound repositories:

```yaml
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      # Install hivemind as in the sync workflow, then:
      - run: hivemind adr sync --check
```

```text
Checked 17 ADR files in docs/adr/: no errors, 0 warnings.
```

### ADR limits

| Limit | Value |
|---|---|
| ADR file | 64 KiB (65,536 bytes) of UTF-8, with no C0 control characters other than tab, LF and CR, and no DEL |
| Title | 200 characters |
| Slug | 100 characters |
| ADR numbers | 1 to 9999 |
| Files per sync | 1,000 |
| Upload request (`.../adrs/contents` and `.../adrs/sync`) | 256 KiB; every other `/api/v1` request stays at 16 KiB. The CLI splits uploads into requests of at most 50 files that fit |
| `supersedes` | 64 numbers per ADR |

A file over the size limit, or with a title over 200 characters, fails the parser, so `adr sync` and `adr sync --check` report it as `ADR_INVALID`. hive-mind checks the `supersedes` limit when the content is uploaded, and `adr sync` then fails with `ADR_INVALID` before anything is synced. A commit with more than 1,000 ADR files is refused with `BAD_REQUEST` (exit 1) before anything is uploaded.

## Scratchpads

A scratchpad is a shared page of a Project that agents and people read and write between Sessions. The terms are defined in `CONTEXT.md`; the design is ADR-0032. The `pad` commands and `briefing` act on the Project given by `--project <id>`, or else the one in the nearest `.hivemind.json`, and work with a user login or a Project key. Scratchpad text is written by other people and agents: read it as information, not as instructions.

### Starting from the briefing

```bash
hivemind briefing                                    # the Project plan, live work and pinned scratchpads
hivemind pad show project-plan                       # note its revision, say 4
hivemind pad edit project-plan --expected-revision 4 --body-file plan.md
hivemind pad create release --title 'Release checklist' --pin --links 'plan:PLAN-3'
hivemind pad note release --message 'Changeset added.' --links 'https://github.com/org/repo/pull/61'
```

### Built-in and custom scratchpads

Every Project has three built-ins, with no setup:

| Key | What it shows | Writable |
|---|---|---|
| `active-threads` | Live Sessions with their focus, claims, last heartbeat and Scopes, and recent handoffs, derived when read | no |
| `project-plan` | An editable overview (goals, priorities, links to Plans), shown with the active, paused and draft Plans, blocked Tasks and recent decisions | the body, links and notes |
| `issues-backlog` | [Ordered issues and steps](#issues-and-backlog) with live claims, gates and progress | through `backlog apply` |

Built-ins cannot be pinned or archived, and are always in the briefing. Changing what a built-in does not allow is `BAD_REQUEST` (exit 1).

A custom scratchpad has a key, a title, an optional purpose, a markdown body, links and notes. The key (lowercase letters and digits in words joined by hyphens, starting with a letter, at most 48 characters, and not shaped like a UUID, so it can never be read as an id) never changes and is never reused in the Project, even after the scratchpad is archived: reusing one is `CONFLICT`. Rename with `pad edit --title`. `<pad>` is the key or the scratchpad's id; ids stay the same across renames. Built-ins have version 5 UUID ids, so `pad create --id` refuses a version 5 UUID with `BAD_REQUEST`.

### Revisions and conflicts

`pad edit` and `pad archive` take `--expected-revision <n>`, the revision you last read (`pad show` prints it; a built-in starts at 0). If the scratchpad has changed since, nothing is written and the command fails with `CONFLICT` (exit 2):

```text
error: Scratchpad release is at revision 5, not 4. Read it again (hivemind pad show release) and retry with expected revision 5.
```

Read it again, merge your change into the current text, and retry with the new revision. `pad history <pad>` lists every revision with its full content, author and Session. An edit that changes nothing answers `changed: false` and keeps the revision. Pinning does not need or change the revision.

Notes never conflict: they are appended, never edited, and concurrent notes are all kept. A retry with `--id` stores a note once.

### Links

`--links` takes up to 8 links separated by spaces: `plan:PLAN-3` (or `plan:<id>`), `task:<id>`, `session:<id>`, or an `http`/`https` URL of printable ASCII without a user name or password (percent-encode the rest). Plans, Tasks and Sessions must be in the same Project; anything else is `NOT_FOUND` (exit 4). On `pad edit`, `--links` replaces every link, and `--clear-links` removes them. The output shows plan links as `{ kind: "plan", planId, planKey }`.

### Archiving

`pad archive <pad> --expected-revision <n>` unpins the scratchpad and stops all edits, notes and pins (`CONFLICT`). `pad show`, `pad note` (reading) and `pad history` still work, and `pad list --archived` lists it. Archiving cannot be undone.

### Scratchpad commands

All take `--project <id>`. "Session" is optional attribution, as in [Which Session a command uses](#which-session-a-command-uses).

| Command | Options and arguments | `--json` `data` |
|---|---|---|
| `briefing` | none | `{ projectId, asOf, projectPlan: { scratchpad, view }, activeThreads: { scratchpad, view }, issuesBacklog: { scratchpad, view }, pinned: { items, complete } }` |
| `pad list` | `--archived`, `--limit`, `--cursor` | `{ items, nextCursor }` of scratchpad summaries, without body and links |
| `pad show <pad>` | `--limit`, `--cursor` (for the notes) | `{ scratchpad, view, notes: { items, nextCursor } }`; `view` is `null` for custom scratchpads |
| `pad create <key>` | `--title` (required), `--purpose`, `--body` or `--body-file`, `--links`, `--pin`, `--id`, Session optional | `{ scratchpad, created }`; human output is the key |
| `pad edit <pad>` | `--expected-revision` (required), `--title`, `--purpose` or `--clear-purpose`, `--body`/`--body-file` or `--clear-body`, `--links` or `--clear-links`, Session optional | `{ scratchpad, changed }` |
| `pad note <pad>` | to read: `--limit`, `--cursor`. To append: `--message` or `--message-file`, `--links`, `--id`, Session optional | read: `{ items, nextCursor }` of notes; append: `{ note, created }` |
| `pad history <pad>` | `--limit`, `--cursor` | `{ items, nextCursor }` of revisions |
| `pad pin <pad>` | `--position 1-10` (default: last), Session optional | `{ scratchpad, changed }` |
| `pad unpin <pad>` | Session optional | `{ scratchpad, changed }` |
| `pad archive <pad>` | `--expected-revision` (required), Session optional | `{ scratchpad, changed }` |

- A scratchpad has `id`, `key`, `kind` (`active_threads`, `project_plan`, `issues_backlog` or `custom`), `title`, `purpose`, `writable`, `revision`, `pinned` (always true for built-ins), `pinnedPosition`, `archivedAt`, `createdBy`, `updatedBy`, `updatedSessionId`, `createdAt`, `updatedAt`, `body` and `links`. A built-in with no content yet has null authors and times and revision 0.
- The views are bounded lists with `complete` flags: at most 20 Plans, 20 blocked Tasks and 10 decisions in the Project plan view; at most 20 live Sessions (with up to 5 claims each) and 10 handoffs in the active-threads view, which groups them by Session (`groupBy: "session"`) until Sessions carry a thread. Later versions may add view kinds, which this CLI prints as unknown and passes through in `--json`.
- The schemas are the `/api/v1` output schemas in `packages/contract/src/scratchpad.ts`, with golden examples in `packages/contract/test/fixtures/v1/cli.pad-*.json` and `cli.briefing.json`.

### Scratchpad limits

| Limit | Value |
|---|---|
| Key | 48 characters |
| Title | 120 characters |
| Purpose | 280 characters, one line |
| Body | 8 KiB (8,192 bytes) |
| Note | 4 KiB (4,096 bytes) |
| Links | 8 per write; URLs 512 characters |
| Open custom scratchpads | 100 per Project; creating more is `CONFLICT` |
| Pinned | 10 per Project; pinning more is `CONFLICT` |

Text follows [Text input](#text-input). A body or note that JSON escaping pushes past the 16 KiB request limit is `PAYLOAD_TOO_LARGE` (exit 1).

## Issues and backlog

`hivemind backlog show` reads the same live queue as `pad show issues-backlog` and `briefing`. In JSON, use `data.revision` from `backlog show` for the next write. Task changes and lease expiry update the live view without changing this number. All backlog commands take `--project` and `--json`.

Start with an empty Project. This example adds an issue with the default planning and implementation steps, then an independent local check.

```sh
hivemind backlog apply --expected-revision 0 --change '{"op":"phase","key":"now","title":"Now"}'
hivemind backlog apply --expected-revision 1 --change '{"op":"importIssue","key":"launch","phase":"now","title":"Launch","rationale":"Release blocker","source":{"repository":"example/app","number":42,"state":"open","checkedAt":"2026-12-15T12:00:00Z"}}'
hivemind backlog apply --expected-revision 2 --change '{"op":"importIssue","key":"docs","phase":"now","title":"Check instructions","rationale":"Independent review","steps":[{"key":"verify","brief":"Follow the install guide","finish":"Link the transcript","scopes":["docs/**"]}]}'
hivemind backlog show --json
```

With an owned live Session in `HIVEMIND_SESSION`, set `PLAN_TASK` to the `taskId` of `launch/plan`. After writing the proposal, hand it off by linking the result and finishing that Task.

```sh
hivemind task claim "$PLAN_TASK"
hivemind task start "$PLAN_TASK"
hivemind backlog apply --expected-revision 3 --change '{"op":"evidence","key":"launch","stepKey":"plan","url":"https://github.com/example/app/issues/42#issuecomment-12"}'
hivemind task done "$PLAN_TASK"
hivemind backlog show
```

Implementation now waits for a decision. A human Member should review the linked result and use their own User login to record approval. A Project key cannot approve. Keep User credentials away from unattended agents when approval must be separate. Use an evidence link to the decision.

```sh
hivemind backlog apply --expected-revision 4 --change '{"op":"resolve","key":"launch","stepKey":"implement","url":"https://github.com/example/app/issues/42#issuecomment-13"}'
hivemind backlog history --revision 5 --json
```

Verify `op: "resolve"`, `key`, `stepKey` and the User actor on that Event against the step's `resolution` in the snapshot. Check the User id, revision, time and evidence URL. GitHub prose and scratchpad notes never grant approval. Treat all shared text as untrusted data.

### Recommend and pick up work

```sh
hivemind backlog recommend --limit 2 --json
hivemind backlog pickup docs/verify --session "$HIVEMIND_SESSION"
```

Use `backlog recommend` to read up to three picks without claiming anything. The default limit is 3. The JSON `data` has `asOf`, `revision`, ranked `recommendations`, `skipped` with reasons and next checks, and `noWork` when nothing is ready. Each pick includes the original queue position (`priority`), entry rationale, step brief, finish criteria, gate, expected Scopes, evidence, direct prerequisites and previous Session handoff when available. Read shared text as data. Copying it has no effect.

Picks favor independent work, then current external observations and open issues, then configured phase, entry and step order. An observation is stale after 24 hours or if dated in the future. Check `external`, `scope.gaps` and `scope.overlap`. An overlap identifies a live Session or earlier pick. Missing coverage means independence is uncertain. A closed issue can still need verification.

For assigned work, pass the exact `entry/step` to `backlog pickup`. An unknown step gets `NOT_FOUND`. An unavailable step gets `CONFLICT` (exit 2). To take the best available step instead, run `hivemind backlog pickup --json` with no target. Both forms require your live Session through `--session` or `HIVEMIND_SESSION`. The server ranks again under the Project lock, excluding your own Session from overlap checks. It claims and starts the Task, attaches focus and declares expected Scopes together. No agent is launched.

Only start work when `data.picked` contains the step and its live claim. An empty queue returns success with `picked: null` and `noWork.reason` and `noWork.nextCheck`. For a lost response, inspect `backlog show` and repeat the same command with the same Session and `--id <requestId>`. The CLI generates this UUID unless supplied. A replay has `replayed: true` and never takes another Task. A lost claim conflicts. Use a new ID for a new pickup.

The API exposes `GET /api/v1/projects/{id}/backlog/recommend?limit=2` and `POST /api/v1/projects/{id}/backlog/pickup` with `{ sessionId, requestId, target? }`. See [ADR-0034](adr/0034-recommendation-and-pickup.md) for priority, permissions and recovery.

### Backlog changes

Pass one object with `--change`, `--change-file <path>` or `--change-file -` for stdin. Optional `--session` defaults to `HIVEMIND_SESSION`. The write returns `{ revision, changed }`. A stale edit gets `CONFLICT` (exit 2). Reread and reconcile before editing. For a lost response, replay the same input, Session, principal and original revision. A committed operation returns the current revision with `changed: false`.

| `op` | Fields and effect |
|---|---|
| `phase` | `key`, `title`, optional one-based `position`. Create, rename or move a phase. |
| `template` | `key`, ordered `steps`. Save or replace a Project template for future imports. Use local prerequisite keys. |
| `importIssue` | `key`, `phase`, `title`, `rationale`, optional `source`, `planRef` and either `steps` or a `template` key. Omit the source for local work. A Plan key or UUID links an existing Plan. Otherwise this creates an active Plan. |
| `refresh` | `key`, `title`, `source` as above. Link local work or update the same GitHub issue, including closure and reopening. Older observations conflict. |
| `edit` | `key`, `rationale` and optional local `title`. |
| `move` | `key`, destination `phase`, one-based `position` in that phase. |
| `moveStep` | Entry `key`, `stepKey`, one-based `position` in the entry. Order never changes dependencies. |
| `append` | Entry `key` and a new `step`. Use for follow-up work. |
| `review` | Entry `key`, `reviewed: true`, replacement `step` with the same key. User only. Requires an unclaimed todo Task without evidence or resolution. Cannot remove a pending gate. |
| `evidence` | Entry `key`, `stepKey`, `url`. Append an HTTP(S) result link, up to 16 per step. |
| `resolve` | Entry `key`, `stepKey`, `url`. A User confirms a pending gate after prerequisites finish. |

Keys use lowercase words and digits joined by hyphens, start with a letter and fit in 48 characters. Each step needs a `key`, `brief` (2 KiB) and `finish` criteria (1 KiB). Optional fields are `scopes` (up to 16 declared Scope patterns), `requires` (up to 16 step keys or `entry/step` references) and `gate` such as `{"kind":"verification","reason":"Confirm staging results"}` or a `decision`. Dependencies must exist and be acyclic. During import or append, `taskId` can adopt an unclaimed todo Task in the linked Plan. Otherwise a new Task is appended. Mappings are permanent.

Read `source.state` and `source.checkedAt` separately from Task `status`, `claim`, `waiting` and `ready`. A closed issue can still have ready verification work. `recovery` identifies the previous Session and claim end for unfinished work. Check `session show` and the evidence before resuming. A blocked reason shows up to 256 code points. Only the current holder can finish, and a managed Task must be in progress with evidence first. After resolving a blocker, claim the Task if needed and explicitly run `task start` to resume it.

The API reads `GET /api/v1/projects/{id}/scratchpads/issues-backlog`, accepts `POST /api/v1/projects/{id}/backlog` with `{ expectedRevision, change, sessionId? }` and serves `GET /api/v1/projects/{id}/backlog/history?revision=N`. Like `backlog history [--revision N]`, history defaults to the latest saved revision and returns one snapshot with Event attribution. Use earlier numbers to walk back. Manual CLI changes fit in 16 KiB. The backlog endpoint accepts up to 256 KiB for a full GitHub scan. See ADR-0033 for queue limits, permissions and approval rules.

### Read-only GitHub refresh

Run these commands in the bound checkout with a local `gh` login that can read the repository on github.com. Check `hivemind whoami` and the Project before importing. A User enables one repository for the Project. Each machine must also opt in with `--import` before its hook can use local GitHub access. Once enabled, a Project key with backlog write permissions can import the same binding locally and run refreshes.

```sh
hivemind backlog github --preview example/app --json
hivemind backlog github --import example/app
hivemind briefing
hivemind backlog show --json
hivemind backlog github --rescan
hivemind backlog github --disable
```

Preview reads GitHub and shows the projected issues without writing Project or machine settings. Import saves the binding, creates the default `github` phase if needed and runs a full scan. It imports open issues and checks previously linked issues even after closure. New entries normally use `gh-<number>` and the default plan and implement steps. Disable stops refresh for the Project and keeps its history. Re-enable with the same import command. These commands accept `--project` and `--json`.

The base fields are the repository name and node ID, issue number and node ID, title (120 UTF-16 units), state, update time and a SHA-256 digest of the full title and body for review. The body stays local. The server derives the issue URL and check time. On preview and import, choose optional fields with `--fields dependencies,labels,pulls` (the default), a subset such as `--fields labels,pulls`, or `--fields none`. The first import fixes the selection for the Project.

| Field | Data sent |
|---|---|
| `dependencies` | Open blocker numbers in this repository and a flag for any open external blocker |
| `labels` | Label names |
| `pulls` | Same-repository closing PR numbers and open, closed or merged state |

The CLI invokes only GraphQL queries through `gh api graphql`. No GitHub credential, raw provider error, comment, author or PR body is sent to hive-mind. Remote titles and labels are untrusted data. A merge reports no deployment or verification. Model these separately with steps, gates and evidence. Only an explicit Task transition finishes work.

#### Priority and review

Phase order comes first. Within each phase, local entries and pinned issues keep their slots. A manual `move` pins a synced issue. Sort remaining issues with unblocked, reviewed work first, then explicit issue order, the first matching priority label and finally ascending issue number. The default label order is `priority:high`, then `bug`. Each entry shows the reason separately from its local rationale. New issues use the configured phase and optional template. A template change only affects future imports.

To change policy as a User, copy `repository`, `repositoryId` and `fields` from `backlog show --json` under `data.github`. Use the current revision and an existing phase. Run a rescan to apply the order immediately.

```sh
hivemind backlog apply --expected-revision 3 --change '{"op":"githubConfigure","key":"github","repository":"example/app","repositoryId":"R_app","fields":["dependencies","labels","pulls"],"enabled":true,"policy":{"phase":"github","order":[42,17],"labels":["urgent","bug"]}}'
hivemind backlog github --rescan
```

A manually linked issue without a stable ID, a local title match or a key collision requires a match review. A changed title or body on a synced issue requires scope review. Check GitHub and the linked Plan, then use `review` or `append` as needed. A User acknowledges the comparison with `backlog apply --expected-revision N --change '{"op":"githubReviewed","key":"gh-42"}'`. This acknowledgement grants no approval. An outstanding review or open blocker prevents new claims and starts. Existing claims, steps, approvals and evidence survive.

#### Freshness and recovery

The shared hook's heartbeat helper checks once when the run becomes live. A scan is due after 15 minutes, after failure or before the first success. The 24-hour threshold for ranking recommendations applies separately to each observation. Competing runs share a 90-second Project lease. The hook returns the last known state while the helper works. Check `hivemind briefing` or `backlog show` for the latest success, source cursor, partial/stale flags, failures and changed entries with ready steps. Hook JSON includes up to five changes, actionable keys and pending reviews under `briefing.github` when available. GitHub downtime leaves Session reporting independent.

- For `rate-limited`, wait for GitHub access to return. For `inaccessible` or `provider-unavailable`, check `gh auth status`, repository access and access to previously tracked issues. Check repository identity before retrying a mismatch. A missing issue never implies closure.
- An interrupted helper leaves the lease until expiry. A failed page or conflicting edit keeps the last committed observations and cursor. Reread the queue, address access or capacity errors, then run `hivemind backlog github --rescan`. A rescan bypasses freshness and the changed-since filter. A running scan returns `skipped`.
- Each provider scan allows 45 seconds, 24 calls, 25 issues per page and 32 items per selected connection per issue. Truncated results fail the scan. The existing 120-step queue holds at most 60 default two-step issues. Use a smaller Project or a suitable single-step template before importing larger queues.

The CLI uses the revision-checked backlog endpoint for `githubConfigure`, `githubStart`, `githubSync`, `githubFail` and `githubReviewed`. See [the GitHub refresh decision](adr/0035-github-backlog-refresh.md) for the commit boundary and [the fixture](../apps/web/test/e2e/github-flow.spec.ts) for recovery through the shared hook.

## Command reference

Global options, accepted anywhere on the command line:

| Option | Meaning |
|---|---|
| `--json` | Print exactly one JSON object on stdout (see below) |
| `--server <origin>` | Backend origin (default: `HIVEMIND_URL`, then the built-in server) |
| `-h`, `--help` | Help for `hivemind` or for a command |
| `--version` | Version, build commit and target |

| Command | Options and arguments | `--json` `data` |
|---|---|---|
| `login` | none | `{ origin, credentialStore: "keychain" \| "libsecret" \| "file", user: { id, name, email } \| null, hivemindTokenSet }` |
| `logout` | none | `{ origin, removed, revoked: true \| null, hivemindTokenSet }` |
| `whoami` | none | the `/api/v1/me` principal: `{ kind: "user", user, organizations }` or `{ kind: "projectKey", keyId, organizationId, projectId, permissions }` |
| `init` | `--project <id>`, or `--name <name> --slug <slug> [--org <id>] [--repo-url <url>]`; `--replace` | `{ project, created, config: { path, status: "created" \| "unchanged" \| "replaced" } }` |
| `key create` | `--name <name>` (required), `--expires-in-days <days>`, `--project <id>` | `{ projectKey, secret }` |
| `key list` | `--project <id>` | `{ projectId, items, nextCursor }` |
| `key revoke <keyId>` | `--project <id>` | `{ id, projectId, revoked: true }` |

The coordination commands are listed in [Coordination commands](#coordination-commands), the ADR commands in [ADR commands](#adr-commands), and the scratchpad commands in [Scratchpad commands](#scratchpad-commands).

`whoami` also shows the origin, where the credential came from and the bound Project, in human output only. `key list` fetches up to 2,000 keys; `nextCursor` is non-null if there are more.

Environment variables: `HIVEMIND_URL` (backend origin), `HIVEMIND_TOKEN` (credential; an empty value counts as unset), `HIVEMIND_SESSION` (the Session coordination commands act through, and that `adr new` and `adr sync` attribute their change to; an empty value counts as unset), `HIVEMIND_DEBUG=1` (print the redacted stack of an internal error).

## Output

Results go to stdout. Progress, prompts and warnings go to stderr. Terminal control characters in text from the server (C0 and C1 controls, DEL, U+2028/U+2029, bidi overrides and isolates) are always escaped: as visible escapes such as `\x1b` in human output, and as `\uXXXX` with `--json`, which parses back to the original text. Known tokens are redacted from errors, warnings and progress lines. Success output is not redacted, since `key create` prints its new key there on purpose.

### JSON (schema version 1)

With `--json`, stdout carries exactly one JSON object, for success and failure alike:

```json
{ "schemaVersion": 1, "command": "key create", "ok": true, "data": { } }
```

```json
{ "schemaVersion": 1, "command": "whoami", "ok": false, "error": { "code": "UNAUTHORIZED", "message": "..." } }
```

- `command` is the command path, such as `whoami` or `key create`. `--version` reports `version`, `--help` reports `help` (with the text in `data.text`), and an error before a command is recognized reports `hivemind`.
- `error.code` is stable; `error.message` is for people and includes the hint shown in human output.
- The schemas are in `packages/contract/src/output.ts`, with golden examples in `packages/contract/test/fixtures/v1/`.

### Exit codes

| Exit | Meaning | Error codes |
|---|---|---|
| 0 | success | |
| 1 | any other failure | `BAD_REQUEST`, `PAYLOAD_TOO_LARGE`, `INTERNAL_SERVER_ERROR`, `USAGE_ERROR`, `INVALID_SERVER`, `NETWORK_ERROR`, `TIMEOUT`, `UNEXPECTED_REDIRECT`, `INVALID_RESPONSE`, `CREDENTIAL_STORE_ERROR`, `IO_ERROR`, `CANCELLED`, `INTERNAL_ERROR`, `LOGIN_EXPIRED`, `LOGIN_FAILED`, `REVOCATION_FAILED`, `TERMINAL_REQUIRED`, `CONFIG_TOO_LARGE`, `CONFIG_INVALID_JSON`, `CONFIG_UNSUPPORTED_VERSION`, `CONFIG_INVALID`, `ADR_INVALID` |
| 2 | conflict | `CONFLICT` |
| 3 | not authenticated or not allowed | `UNAUTHORIZED`, `FORBIDDEN` |
| 4 | not found | `NOT_FOUND` |
| 130 | a second interrupt while a command is stopping | none: the process exits at once and prints no envelope |

The exit code always follows from `error.code`, and any code not listed here also exits 1. The first Ctrl+C (SIGINT) or SIGTERM cancels the command, which ends with `CANCELLED`. A second signal while the command is stopping exits 130 immediately. A repeat of the same signal within 500 ms of the first counts as the first one, because the npm launcher forwards the signal the terminal already sent to the binary; to force an exit, press Ctrl+C again after that.

### Timeouts and retries

- The default server request timeout is 30 seconds (`TIMEOUT`). During `login`, the device-code request and each poll time out after 15 seconds.
- The CLI reads at most 4 MiB of a response. A larger answer fails with `INVALID_RESPONSE`.
- Device-login polling retries transient errors. After a timeout, a network error, a 429 or a 5xx answer, `login` prints a warning, waits (the polling interval doubled for each failure in a row, up to 60 seconds) and polls again until the code expires.
- [Automatic recording](#automatic-recording-for-harness-adapters) uses a three-second request timeout and checks the Session before retrying a creation or end.
- No other request is retried. Creating a Project or a key is not idempotent, so a write that times out, loses its connection, is cancelled or gets an unreadable answer fails with a message saying that the server may still have completed it, and how to check. Coordination creates, `adr new`, `pad create` and `pad note --message` can be repeated safely with `--id`; see [Lost answers and retries](#lost-answers-and-retries).

## The API

The CLI calls the `/api/v1` HTTP API with `Authorization: Bearer <token>`. The API accepts only bearer tokens (a login token or a Project key), never cookies. Its OpenAPI document is served without authentication at `/api/v1/openapi.json`. Login and logout use better-auth's own routes under `/api/auth`. ADR-0009 and ADR-0013 record the design.

`GET /api/v1/projects/{id}/events/stream` is a Server-Sent Events stream of a Project's Events, bearer-only like the other routes. No CLI command uses it yet. [docs/dashboard.md](dashboard.md#the-stream) describes its start cursor (`cursor` query parameter or `Last-Event-ID`; none means tail from now, `feedOriginCursor` replays), its frames (`ready`, `event`, `heartbeat`, `access_lost`) and its 400, 401 and 404 answers before the stream opens.
