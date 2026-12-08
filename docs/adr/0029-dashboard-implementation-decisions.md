---
status: accepted
date: 2026-12-08
---

# Dashboard implementation decisions

## Context

The decisions below about the dashboard, the home page, the public pages and the design system's CSS were recorded as code comments until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. They extend ADR-0010 (live updates over SSE), ADR-0018 (the home dashboard), ADR-0016 and ADR-0019 (the design system and the app shell) and ADR-0003 (request data inside Suspense). `docs/dashboard.md` and `docs/design-system.md` describe the resulting behaviour. [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue; the live-update design is [#11](https://github.com/CuriouslyCory/hive-mind/issues/11).

## Decision

### Request data, errors and hydration

- `AppNav` (`apps/web/src/app/(app)/_shell/app-nav.tsx`) renders inside Suspense because `usePathname()` is request data on a dynamic route; its fallback is `AppNavView` with no pathname, so nothing is marked current. `Viewer` (`_shell/viewer.tsx`) renders nothing when signed out, because the page itself redirects. Both refine ADR-0019's app shell.
- `DashboardError` (`apps/web/src/app/(app)/_components/dashboard-error.tsx`) shows nothing from a failed read beyond the error digest, because Next.js sends server errors to the browser only as a digest in production; the digest is the reference for finding the server log.
- `paths.ts` (`apps/web/src/app/(app)/_components`) encodes every id with `encodeURIComponent` when building dashboard URLs, although ids come from the database, so no stored value can change the shape of a path.
- `Freshness` (`apps/web/src/app/(app)/_home/freshness.tsx`) keeps the clock that measures data age null until it mounts, so the server render and the hydration render produce the same markup.
- `TimeText` (`apps/web/src/app/(app)/tracker/_components/shared.tsx`, via `formatUtc`) renders stored times in UTC to the minute, so the server render and the browser's hydration produce the same text whatever the viewer's time zone.
- `apps/web/src/app/sign-in/page.tsx` reads the return path inside a Suspense boundary, because it is request data and the page is otherwise prerendered; the fallback is a working Sign in button that returns to `/`.
- `SignInButton` (`apps/web/src/app/sign-in/sign-in-button.tsx`) stays disabled until it has hydrated, because the prerendered page shows the button before its script runs and a click then would do nothing.
- `SignInButton` resets its pending state on a `pageshow` event with `persisted`, because coming Back from GitHub the browser can restore the page from its back/forward cache exactly as it left: pending and disabled.
- `SignInButton` refocuses the button after a failure when focus is on `<body>`, because disabling the focused button while pending drops focus to the body, and a keyboard user must be able to retry from the button.
- `apps/web/src/app/(marketing)/welcome/page.tsx` sets `metadataBase` to the production origin on the landing page only, because it is the only page that needs absolute URLs (its canonical link and `og:url` point at `/`); the root layout sets none.

### Home page filter (`apps/web/src/app/(app)/_home/filter-input.tsx`, `filter-controller.ts`)

- `FilterInput` applies the filter by replacing the URL (debounced; Enter at once) and letting the server render the filtered page. This relies on Next not remounting the page for a search-param change, so the field keeps focus and its text while the new page loads.
- `normalizeFilter` trims and cuts the text exactly as `parseHomeParams` does, so the URL the field requests is the URL the page comes back with, and `rendered` can recognize the field's own navigations.
- `createFilterController` compares a new filter with the last `q` requested (by the field or by the URL), not the `q` in view, so an edit back to the visible `q` still applies while a request for another `q` is loading.
- `FilterInput` reacts to rendered state keyed by its URL (`homeHref(params)`), so a `router.refresh()` of the same state (the 15-second refresh) is not a navigation and does not drop a pending edit.
- On blur, `FilterInput` applies a pending edit only when `document.hasFocus()`. When focus leaves the window (another app, the browser's Back button), the edit stays pending, so Back cancels it instead of the edit replacing the entry Back shows.
- `FilterInput` ignores Enter when `isComposing` is set or `keyCode` is 229, because Enter that confirms an IME composition is not a submit, and Safari reports it after `compositionend` with keyCode 229.

### Home page freshness (`apps/web/src/app/(app)/_home/freshness.tsx`, `freshness-controller.ts`)

- `Freshness` relies on Cache Components hiding a page the reader left in a React Activity, which runs effect cleanups so its timers and listeners stop. On reveal (Back) the effects run again in declaration order, and that order is load-bearing: `receive` first keeps the age of a snapshot already received, then `start` refreshes at once if that data is old.
- `createReceiptLog` remembers a bounded number of snapshot receipts. An older snapshot it has forgotten is given the earliest receipt time still remembered, a lower bound on its age, so a restored old render never looks fresher than it is.
- `FreshnessView` renders the "Updating" suffix `aria-hidden`, because it flickers on every refresh and announcing it would be noise for screen-reader users.

### Project live updates (`apps/web/src/components/dashboard`, `apps/web/src/lib`)

- The Project layout (`apps/web/src/app/(app)/projects/[projectId]/layout.tsx`) reads no request data, not even `params`, so it stays in the static shell; each page authorizes its own reads. It mounts `ProjectLiveUpdates`, so one subscription and its cursor survive moving between the Project's pages. `ProjectLiveUpdates` renders its `PathnameReporter` inside its own Suspense boundary, because the pathname of a dynamic segment is request data.
- A layout does not re-render when its page changes, so the starting cursor never comes from the layout: each page registers its own snapshot's fence with `ProjectLivePage`. `ProjectLivePage` is rendered from the same server snapshot as the page's data, so the fence, scope and `asOf` change together with the data on every refresh; otherwise the stream could resume from a fence that does not match what is on screen.
- `ProjectLiveUpdates` observes refresh completion through a transition, because `router.refresh()` returns nothing: it runs the refresh inside `startTransition`, and the promise the scheduler awaits resolves when `isPending` returns to false (React has committed the refreshed payload) or after `REFRESH_SETTLE_TIMEOUT_MS`.
- `createProjectLiveRegistry` (`project-live-registry.ts`) stays lossless across a change of page. A page's snapshot holds every Event before its fence F, and the stream filters each Event with the scope active when it arrives. When a page with a different scope key becomes active while the processed cursor C is past F, the page is refreshed once, because Events in (F, C] were filtered with another page's scope. With an unchanged scope key nothing is refreshed, since a relevant Event already requested a refresh that the router runs after the navigation; a stream behind F only repeats Events the page already has.
- `sync` in `project-live-registry.ts` restarts a stopped (`error` or `closed`) stream only when the page on screen offers a different render's fence than the one the stream started from, so a cursor the server rejects is never retried in a loop.
- `createProjectEventStream` (`project-event-stream.ts`) allows one resnapshot per fault. The allowance resets only when a connection from the adopted fence proves healthy (it delivered a frame and stayed open `HEALTHY_CONNECTION_MS`), so a later 400 is treated as a new fault rather than a second rejection of the same fence.
- `LiveStatusView` (`live-status.tsx`) renders its `aria-live="polite"` region empty before the first state, because a live region must exist before its content changes for the first change to be announced.

### Home page reads (`apps/web/src/server/dashboard`)

- `readSessionsSection` (`home.ts`) reads live and ended Sessions as separate queries ordered by stored columns (live and not-yet-recorded abandoned Sessions by `last_heartbeat_at`, terminal ones by `ended_at`), not by effective status, so the order can come from an index or a top-N sort. It restates the rule of `effectiveSessionStatusSql` as plain conditions.
- `readEvents` (`home.ts`) finds the newest Events per Project through `event_project_id_seq_idx` (at most `limit` entries per Project) and merges them by `seq`, because a single `project_id in (…) order by seq desc` could walk the global `event_seq_unique` index through every tenant's newer Events.
- `readAgents` (`home-analytics.ts`) reads each Session's `session.started` and `session.heartbeat` Events from one `ACTIVE_GAP_SECONDS` gap before the range start, so a heartbeat gap that crosses the range start still contributes its part inside the range to active time.
- `scopeMatchesPath` (`home-analytics.ts`) counts a Scope comparison the matcher cannot decide as a match when marking hot paths, because an undecided overlap is shown as possible, never as disjoint.
- `loadRecentDecisions` (`home-decisions.ts`) examines at most `DECISION_MAX_BATCHES` × `DECISION_BATCH_SIZE` (4 × 50 = 200) of the newest matching `plan.decision_recorded` Events, to keep each read bounded. If that many in a row are unreadable by this build, the panel shows only the readable ones among them and nothing older.
- `loadRecentDecisions` pages by `(effective_at, seq)` with the database's own text of `effective_at` as the position, because a JavaScript `Date` would drop its microseconds and repeat or skip rows.
- `likePattern` (`like-pattern.ts`) escapes `\`, `%` and `_` with a backslash, because backslash is Postgres's default LIKE escape character, so the same pattern works with Drizzle's `ilike` and with an explicit `ilike … escape '\'`.
- Attributions (`Attribution` in `queries.ts`, and `loadHomeNames` in `home-attribution.ts` with the same rules across Projects) name a Project key only through its binding to the Project the record belongs to, show a key whose binding is gone as revoked, and never show the key's secret prefix (`apikey.start`), because every Member of the Organization sees attributions.

### Tabs (`apps/web/src/app/(app)/_home/nav-tabs.tsx`)

- `NavTabs` keeps the tab selection in the URL (choosing a tab replaces it and the server renders the page) and uses manual activation: arrow keys only move focus, and Enter or Space selects, because every selection is a server read and automatic activation would start one per arrow press.

### Design-system and page CSS (`apps/web/src/design-system`, page stylesheets)

- `components.css` repeats the focus ring for `.hm-btn`, `.hm-input`, `.hm-switch` and `.hm-tab` outside the `hm-base` layer, with a second `.hm-root :is(…)` selector, so a page rule that restyles a control's outline cannot drop the ring: unlayered and inside `.hm-root` (every page, ADR-0019), it outranks such a rule.
- `tokens.css` declares the font stacks on `:root` outside the theme blocks, so a nested `data-theme` cannot reset them; inside `.hm-fonts` (`designSystemFontClassName` in `fonts.ts`) the vendored `next/font/local` families come first.
- `tokens.css` `.hm-card-hive` declares again every component token that reads `--ink`, besides re-pointing the colour tokens (`docs/design-system.md` → Themes), because custom properties resolve where they are declared, not where they are used.
- Page element resets are written at zero specificity, `:where(.hm-home) :where(…)` in `_home/home.css` and `:where(.hm-landing) :where(h1, h2, h3, p, ol)` in `welcome/landing.css`, so every page class and design-system component margin (such as the Card eyebrow and title) wins over them.
- `.project-card` (`_components/project.css`) is `position: relative`, so visually hidden text inside a horizontally scrolling table (absolutely positioned, as `hm-sr-only` is) is clipped with the card instead of widening the page.
- `.home-rail` (`_home/home.css`) sets `min-width: 0` instead of the flex default `min-content`, because a long Project name, which does not wrap, would otherwise widen the rail and squeeze the main column; `apps/web/test/e2e/home.spec.ts` checks the layout with a long Project name.

### Landing page (`apps/web/src/app/(marketing)/welcome`)

- `INSTALL_COMMAND` and `TYPICAL_RUN` in `_components/content.ts` are copies of `docs/cli.md` (Install script; Coordination → A typical run), which is the reference. `apps/web/test/landing-content.test.ts`, and `apps/web/test/e2e/landing.spec.ts` for the install command, read the doc's code blocks and fail when the doc changes and the page does not.
- The dashboard mock (`_components/dashboard-mock.tsx`) uses real tables, so each cell is announced with its column header. On small screens no content is dropped: a column that does not fit (`lp-hide-sm` below 720px; `lp-hide-xs`, the Sessions' heartbeat, below 480px) moves to a secondary line in the main cell (`lp-show-sm`, `lp-show-xs`).
- `landing.css` sets `min-width: 0` on Cells inside `.lp-cells` so the grid sizes them; the Cell component's 184px minimum would otherwise overflow the mock card between 720px and about 900px and on phones, and below 480px the grid drops to one column for the same reason.
- `.lp-band` re-points `--focus` to honey, because the light theme's dark-gold focus colour is too dark to see on the navy band, as the hive Card does in `tokens.css`.
- The layout below 720px is not in the exported design, which is 560px wide at a 390px viewport. `landing.css` chooses it: the top bar drops "Early access" and " with GitHub" (the Sign in `aria-label` keeps the full name, and `site.css` shrinks the logo), and the honeycomb stays inside the column.
- The code blocks (`pre.lp-term` in `page.tsx`, `.lp-install-command` in `landing.css`) wrap long lines instead of scrolling, so they never need a keyboard scroll stop. Each terminal line is its own block with a hanging indent under the text after `$ ` or `# `, and ends with `\n`, so copied text stays one command per line.

## Consequences

- Changing a listed behaviour means updating this ADR, and `docs/dashboard.md` or `docs/design-system.md` where they describe it.
- Code that reads request data (pathname, search params, login session) in the app shell, the Project layout or a prerendered page must stay inside Suspense, or the static shell and prerendering are lost.
- The live-update registry and the resnapshot allowance are what keep the dashboard lossless and stop retry loops; their tests (`apps/web/test/project-live-registry.test.ts`, `apps/web/test/project-event-stream.test.ts`) must change with them.
- The landing page's command copy cannot drift from `docs/cli.md`: edit the doc and the page together.
