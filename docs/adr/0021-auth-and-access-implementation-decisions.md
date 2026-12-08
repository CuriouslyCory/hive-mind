---
status: accepted
date: 2026-12-08
---

# Auth and access implementation decisions

## Context

The decisions below were recorded as code comments in the CLI's login and credential code, the web app's auth routes and the auth schema, until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. It extends ADR-0006 (better-auth and GitHub login), ADR-0007 (tenancy), ADR-0012 (CLI binaries and credential stores) and ADR-0013 (device login and Project keys), under the stack decisions in [#1](https://github.com/CuriouslyCory/hive-mind/issues/1).

## Decision

### CLI transport and origin

- `apps/cli/src/client.ts` attaches the bearer token in its own fetch wrapper, only to requests on the resolved origin, and sends every request with `redirect: "manual"`, treating any 3xx as an error. A token is never forwarded to another origin, and an API request never lands on a sign-in page.
- `apps/cli/src/client.ts` retries nothing automatically, because creation is not idempotent (a key created twice is two keys); after a timeout on a write the error says the server may have completed it.
- `apps/cli/src/client.ts` parses responses with lenient schemas (`z.looseObject`) holding only the fields the CLI reads, not the contract's strict output schemas. The strict schemas reject unknown fields as the server's secret-free guarantee, so validating with them in the CLI would make every additive server change break installed CLIs.
- `apps/cli/src/command.ts` `CommandResult.data`, the `data` of the `--json` success envelope, never contains a login token.
- `apps/cli/src/origin.ts` accepts only a bare origin (scheme, host, port) as the backend address and never reads it from repository files. The origin is the key logins are stored under, so equivalent spellings normalize to one string, and anything that could smuggle a second address (userinfo, path, query, fragment) is rejected rather than stripped.
- `apps/cli/src/origin.ts` `checkOrigin` rejects whitespace, control characters and backslashes before parsing, because the WHATWG URL parser strips leading and trailing spaces, removes tabs and newlines anywhere and reads `\` as `/`, which would accept an address other than the one typed. It also checks the raw input for `?` and `#`, because `new URL` drops an empty query or fragment.
- `apps/cli/src/origin.ts` `normalizeOrigin` never echoes the rejected value in its error, because `HIVEMIND_URL` or `--server` may have been given a token or a URL with credentials by mistake.
- `apps/cli/src/origin.ts` `resolveOrigin` treats an invalid `--server` or `HIVEMIND_URL` as an error and never falls through to the next source, which would silently send credentials to a backend other than the one the user named.

### Device login in the CLI

- `apps/cli/src/device-login.ts` sends JSON bodies to better-auth's device routes, not RFC 8628's form encoding, because the server answers form bodies with 415. It polls at `interval`, adds 5 seconds per `slow_down`, backs off exponentially (capped) on transport failures, 5xx and 429, stops at `expires_in`, and stops at once on denial, expiry, an unknown code or SIGINT. It stores nothing, so an interrupted login leaves no partial credential.
- `apps/cli/src/device-login.ts` accepts the server's `verification_uri` and `verification_uri_complete` only when they are http(s) URLs on the origin the CLI called, and otherwise uses `<origin>/device`. The server builds the page URL from the request's Host header, and the CLI only ever sends people to its own backend.
- `apps/cli/src/device-login.ts` `pollForToken` caps token requests at `expiresIn / interval` as a backstop against a clock bug. Every poll waits at least the initial interval, so the cap is never the binding limit in normal operation.
- `hivemind login` (`apps/cli/src/commands/login.ts`) still succeeds, reporting the User as `null` with a warning, when the `/me` read after storing the token fails: the login is stored and valid, and failing to show the name is not worth failing the command.
- `apps/cli/src/commands/shared.ts` `revokeLoginToken` treats a 401 from better-auth's sign-out route as success, because it means the server no longer accepts the token, which is the goal of revoking it.

### Credential index and file store

- `apps/cli/src/credentials/file.ts` keeps one entry per origin in `credentials.json`: either the token, or a secret-free pointer to the OS store that holds it. The index is the single record of each origin's current login, so a token in the Keychain or Secret Service counts only while the index points at it, and saving anywhere replaces the entry (deleting a file copy in the same atomic write). This stops an old token from coming back when OS store availability changes.
- `apps/cli/src/credentials/file.ts` runs every read-modify-write under a lock file (`transact`), so concurrent `login` and `logout` cannot write back a deleted token, and refuses a corrupt or unknown-version file rather than overwriting it. `apps/cli/src/credentials/manager.ts` makes the OS-store call and the index update inside `transact`, so the two are one critical section.
- `apps/cli/src/credentials/file.ts` `readEntry` takes no lock, because every write is an atomic temp-file rename and a reader sees either the old or the new complete file.
- `apps/cli/src/credentials/file.ts` `transact` still rewrites a file whose mode is too permissive (the write makes it 0600); only foreign ownership and symlinks block a write, and a group- or world-readable file is refused only when reading a secret.
- `apps/cli/src/credentials/file.ts` `configDir` ignores a relative `XDG_CONFIG_HOME`, as the XDG Base Directory spec requires, so a hostile working directory cannot redirect the credentials file.
- `apps/cli/src/credentials/file.ts` `parseDocument` holds entries in a `Map` keyed by origin, so an origin string from the file can never reach `Object.prototype`.
- `apps/cli/src/credentials/manager.ts` `save` keeps the token that an OS-store `set` overwrites. If the following index write fails, it undoes the `set` (restoring the replaced token, or deleting the new one that nothing references), so the index, which still describes the previous login, stays true and that login keeps working.
- `apps/cli/src/credentials/manager.ts` `remove` updates the index before deleting any OS-store copy and never touches `HIVEMIND_TOKEN`. If the index write fails nothing has been deleted, so the login stays usable and the user can retry; a copy that later fails to delete is no longer referenced and is never used.
- `apps/cli/src/credentials/types.ts` separates store failures into `unavailable` (absent or unreachable; the caller may fall back to the next store), `timeout` (cancelled at its bound; falls back like `unavailable` but is reported so the user learns the store hung) and `error` (the store answered with a failure). The caller never silently falls back on `error`, or a token could end up in two places. `CredentialFailure.message` never contains the secret.

### macOS Keychain

- `apps/cli/src/credentials/keychain.ts` marks the Keychain store `promptCapable`, so `selectStores` never returns it without an interactive terminal. Keychain calls are synchronous native calls that macOS can block on an access dialog (for example after an update changes the binary's signature), and nothing in the process can cancel them, so the call is avoided rather than timed out. Items use service `hivemind` and the origin as account.
- `apps/cli/src/credentials/keychain.ts` loads the addon on first use, never at startup, so commands that do not touch credentials, and runs without a terminal, never dlopen it.
- `apps/cli/src/credentials/keychain-binding.ts` `embeddedAddonPath` selects a per-target module (`keychain-addon-darwin-*.ts`) through comparisons on `HIVEMIND_BUILD_TARGET` that Bun folds at build time, so each Darwin binary embeds exactly its own addon and Linux binaries none. It bypasses `@napi-rs/keyring`'s generic `index.js` loader on purpose: that loader makes the bundler chase every platform package, spawns `ldd` to detect musl, and honors `NAPI_RS_NATIVE_LIBRARY_PATH`, which lets the environment load an arbitrary native library into the CLI. Why Bun's own `.node` extraction is avoided is in ADR-0012.
- `apps/cli/src/credentials/keychain-binding.ts` `materializeAddon` writes its scratch file with the `wx` flag, so it fails rather than writing through anything (such as a planted symlink) already at the scratch name. `loadKeyringBinding` dlopens the private copy by its absolute path outside `/$bunfs/`, so Bun loads it as is and extracts nothing to the temp directory.

### Linux Secret Service

- `apps/cli/src/credentials/libsecret.ts` drives the Secret Service through a `secret-tool` subprocess with a hard deadline, after which the child is killed and the call returns `timeout`; an in-process call can block forever and cannot be cancelled (ADR-0012). The secret travels only on the child's stdin, because argv (attribute names, service and origin) is visible to other local users through `ps`.
- `apps/cli/src/credentials/libsecret.ts` `runBounded` kills a child that misses its deadline with SIGKILL, not SIGTERM, because a wedged client may ignore SIGTERM and `secret-tool` holds nothing that needs a clean shutdown. It resolves at once instead of waiting for `close`, which a grandchild holding the pipes open could delay indefinitely. It ignores errors on the child's stdin, because a child that exits before reading fails the write with EPIPE and its exit code reports the real problem.
- `apps/cli/src/credentials/libsecret.ts` `childEnv` passes `secret-tool` this process's environment minus every `HIVEMIND_*` variable: it needs the session bus variables but never the CLI's credentials, such as `HIVEMIND_TOKEN`.
- `apps/cli/src/credentials/libsecret.ts` `NO_SERVICE_PATTERNS` maps the `secret-tool` messages for no usable Secret Service (no session bus, no daemon providing `org.freedesktop.secrets`, D-Bus autolaunch impossible in headless or SSH sessions, a bus without a `login` collection reported as "Object does not exist at path" on Ubuntu 24.04, a locked collection that cannot be unlocked without a prompt) to `unavailable`, which permits the file fallback, not to `error`. `apps/cli/scripts/smoke.ts` runs a real `secret-tool` with no session bus, checks that its error maps to `unavailable`, and prints the message for comparison with the patterns.
- `apps/cli/src/credentials/libsecret.ts` treats exit code 1 with empty stderr as "no matching item", which is how `secret-tool` reports no match (for `lookup`, and for `clear` when another process removed the item after the lookup). `clear` does not say whether anything matched, so `remove` looks the item up first.
- `apps/cli/src/credentials/libsecret.ts` strips at most one trailing newline from `secret-tool lookup` output, because `secret-tool` prints the secret verbatim and adds a newline only when stdout is a TTY.

### Closed auth routes

- `apps/web/src/app/api/auth/[...all]/route.ts` answers 404 for every path `isClosedAuthPath` (`apps/web/src/server/auth.ts`) matches, before better-auth parses it, in addition to `disabledPaths` in `createAuth`. better-auth's `disabledPaths` compares a path with only its trailing slashes removed, so on its own it relies on the router matching no other spelling. `CLOSED_ROUTES` lists the disabled organization routes and the device approve and deny routes for this check. This refines ADR-0013, which names only the `api-key` segment check.
- `apps/web/src/server/auth.ts` `isClosedAuthPath` closes any path with a segment starting `api-key`, or one a router could read as a `CLOSED_ROUTES` entry: it decodes repeatedly, lowercases, reads backslashes as slashes, checks both resolved and ignored dot segments, and fails closed on a path that does not decode cleanly. It does not depend on how better-auth or its router normalize paths, so an upgrade cannot reopen these routes.
- `apps/web/test/support/auth-paths.ts` `authPathVariants` produces every spelling a router could normalize to a closed route (trailing, doubled and leading slashes, encoded and double-encoded slashes, a backslash, an encoded first letter, other case, dot segments), and the tests of closed routes run each one, so a router upgrade that normalizes differently fails a test.
- `apps/web/src/app/api/auth/[...all]/route.ts` gets `auth` lazily, created on the first request, so `next build` can import the module without auth environment variables.
- `createAuth` (`apps/web/src/server/auth.ts`) disables the api-key plugin's per-key rate limit, because its default allows 10 requests a day per key and counts them with a database write on every verification. Request limits are left to general rate limiting (M7).

### Device approval

- `apps/web/src/server/device-approval.ts` `isSameOriginRequest` refuses a device decision POST with no `Origin`, a `Sec-Fetch-Site` other than same-origin, or plain http outside loopback, comparing against the forwarded host Next.js uses. Next.js rejects a server action whose `Origin` names another host but runs one with no `Origin` at all. `apps/web/test/e2e/device-approval.spec.ts` replays the captured action with a foreign, a missing and the page's own origin.
- `apps/web/src/server/device-approval.ts` `viewDeviceRequest` treats a `deviceVerify` answer without `client_id` as unavailable, because better-auth's device plugin includes the client only for the User the code is bound to; that is how a code bound to another User is detected.
- `apps/web/src/server/device-approval.ts` `deviceFailure` classifies device plugin errors by their `error` code and, for `invalid_request`, by better-auth's description text (as of 1.7.14), because the plugin has no finer codes. Tests pin those messages, so an upgrade that changes them fails, and any unrecognized error is rethrown.
- `apps/web/src/server/device-code-guard.ts` `guardDeviceCodeDecisions` runs the device plugin's binding (`incrementOne`) and approve or deny (`update`) writes as one `UPDATE ... WHERE <id and guard>` through `updateMany`, which Postgres re-checks after a concurrent writer commits, so exactly one racing write wins. The loser of a binding race between two Users gets `null` and is not shown the request; if the winner was the same User (two tabs), the loser gets the row and is shown it. The loser of a decision race gets the plugin's "already processed" error. Redemption needs no wrapper because `consumeOne` is a `DELETE ... RETURNING`. This refines ADR-0013's race guard.

### Principals and login session checks

- `apps/web/src/server/api/principal.ts` `withoutCredentials` removes `cookie`, `authorization` and `x-api-key` from the headers passed to server-side `auth.api` calls but keeps Host and forwarded headers (adding Host from the URL for in-process callers), because better-auth resolves its base URL against `allowedHosts` from them. Removing cookies is what stops the bearer plugin from falling back to a browser login session when a bearer token fails.
- `apps/web/src/server/api/principal.ts` `resolveLoginSession` passes `disableCookieCache: true` to `getSession` even though `/api/v1` carries no cookies, so every request reads the login session from the database and a revoked login session fails on its next request.
- `apps/web/src/server/api/principal.ts` `readLiveProjectKey` reads a Project key's liveness, configuration and Project binding from the database and fails closed. The Event stream calls it before every batch instead of re-running the api-key plugin's verification, because verifying the secret records a use of the key and would do so every second.
- `apps/web/src/server/realtime/stream-access.ts` `loginSessionIsLive` treats a login session as live while its `session` row exists, belongs to the User and has not passed `expiresAt`, because revocation deletes the row and better-auth refuses expired rows. It does not re-verify the cookie signature or bearer token, which were verified when the stream opened.
- `apps/web/src/server/realtime/stream-access.ts` `resolveCookiePrincipal` calls `getSession` with `disableCookieCache` and `disableRefresh`: a revoked login session fails at once, and a long-lived or reconnecting Event stream never extends the login session's expiry.

### Project keys

- `apps/web/src/server/api/keys.ts` `createProjectKey` cannot create a key and its `project_api_key` binding in one transaction, because the api-key plugin writes through its own adapter. It authorizes first, has the plugin create and hash the key, then inserts the binding, and deletes the key if binding fails (ADR-0013). A key left behind by a failed delete has no binding, so it authenticates nothing (`resolvePrincipal` requires one).
- `apps/web/src/server/api/keys.ts` `createProjectKey` calls `auth.api.createApiKey` with the already-authorized User's id and credential-free headers (`serverHeaders`), so nothing is re-resolved from the request while the plugin still checks the User's organization role. With headers present the plugin treats the call as a client request, which accepts `remaining` only as `null` (no usage limit), which is what Project keys need.
- `apps/web/src/server/api/keys.ts` `listProjectKeys` returns only usable keys (enabled, not expired) and selects metadata only; the stored hash and the key's first characters are never selected, so they cannot leak into a response.
- `packages/contract/src/keys.ts` takes a relative `expiresInDays` from 1 to 365 (`MIN_KEY_EXPIRES_IN_DAYS`, `MAX_KEY_EXPIRES_IN_DAYS`), the api-key plugin's default bounds. A relative lifetime keeps the CLI's clock out of the expiry decision.
- `packages/db/src/schema/project-api-key.ts` `project_api_key_key_fk` cascades on delete, because the api-key plugin deletes keys itself (on revocation and when it cleans up expired keys during verification); restricting would make those deletes fail, and a binding means nothing once its key is gone. The foreign key names are explicit because the generated defaults exceed Postgres's 63-byte identifier limit.
- `packages/db/src/schema/project-api-key.ts` `project_api_key_project_fk` restricts deleting a Project that still has bound keys, so its keys are revoked first. Cascading would delete only the binding and leave live keys that fail closed but appear in no Project's key list, where no one could find and revoke them.

### Web sign-in

- `apps/web/src/lib/return-path.ts` `safeReturnPath` accepts the sign-in return path only as a same-origin path plus query, because it travels in a query parameter anyone can write into a link. It refuses full URLs, protocol-relative `//host`, any backslash, whitespace or control character (browsers strip or rewrite those before resolving), encoded slashes or backslashes (`%2f`, `%5c`, which can become `//host` after a decode), paths under `/api/` (not pages) and `/sign-in` itself (it would loop), and anything over 512 characters.
- `apps/web/src/app/sign-in/page.tsx` passes `SignInButton` a `callbackURL` already reduced by `safeReturnPath`. better-auth also checks it against the trusted origins, and a same-origin relative path passes both checks.
- `apps/web/src/lib/auth-client.ts` `authClient` sets no `baseURL`, so the browser calls the auth API on the page's own origin and works unchanged on production, preview and local deployments.
- `apps/web/src/app/(app)/sign-out-button.tsx` `SignOutButton` treats both outcomes of `authClient.signOut()` as a failed sign-out: better-auth's client resolves with an `error` field for an error response and rejects only on a network failure.

### Auth schema and preview databases

- `packages/db/src/schema/auth.ts` defines Drizzle relations so better-auth's Drizzle adapter can join tables. The adapter looks up a one-to-many join from `user` as `${model}s`, so the relations `sessions` (login sessions) and `accounts` cannot be renamed.
- `packages/db/src/preview-credentials.ts` `CLEAR_PREVIEW_CREDENTIALS` nulls the OAuth tokens and password in `account` instead of deleting the rows. The tokens are encrypted with production's `BETTER_AUTH_SECRET` but would be usable if it leaked; the rows stay so a GitHub sign-in on the preview finds the same User.

## Consequences

- Changing any behaviour listed here means updating this ADR in the same PR, or superseding it when the decision itself changes.
- A better-auth upgrade must re-check the device plugin's error messages (`deviceFailure`), its write pattern (`guardDeviceCodeDecisions`), the `${model}s` relation lookup and the closed routes; the pinned tests fail when those change.
- The CLI's lenient response schemas and the server's strict output schemas are both deliberate. Tightening the CLI's parsing breaks installed CLIs on the next additive server change.
- The credentials index is the only record of which store holds an origin's login. Code that writes an OS store without updating the index inside `transact` can bring back a revoked token.
