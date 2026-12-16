# Accessibility audit

The target is WCAG 2.2 Level AA, including Level A. This audit covers the web interface a visitor or signed-in member can use in production. It includes the browser portion of CLI login. GitHub's authorization screens, terminal software and the [development tracker](tracker.md) are outside that scope.

## Findings and changes

| Area | Barrier found | Change | WCAG criteria |
| --- | --- | --- | --- |
| Welcome and installation | The terminal example inherited a light background under light text. Copy failure instructions disappeared before a reader could use them. | The example uses its dark container's background. Instructions stay visible and are announced. | 1.4.3, 2.2.1, 4.1.3 |
| Shared navigation and theme | The header could overflow at narrow widths. The viewer's name was clipped or hidden. The theme switch was only 22 pixels tall. | The header and name wrap. The switch has a larger target. Skip destinations show keyboard focus. | 1.4.10, 1.4.12, 2.4.7, 2.5.8 |
| Sign-in, sign-out and device approval | A pending action could lose focus. The rejected code and its error were disconnected. The approval form disappeared with focus still in it. | Pending controls keep focus and guard against repeat activation. The field keeps its value and references the error. The outcome receives focus. | 1.3.1, 2.4.3, 3.3.1, 3.3.3, 4.1.3 |
| Dashboard, Plans and Sessions | Generic page titles, summary links with mismatched names, silent filter changes, and disappearing links made navigation difficult. | Titles identify the view. Summary links use visible text. A status region reports filtered counts. Clearing filters returns focus to search. History links identify the current range. | 2.4.2, 2.4.3, 2.5.3, 4.1.2, 4.1.3 |
| Project navigation and analytics | Long names and paths were truncated. Chart bars and secondary text on tinted surfaces had insufficient contrast. | Names and paths wrap. The bars have contrasting edges and retain their text summary and data table. Secondary text has stronger contrast in both themes. | 1.4.3, 1.4.10, 1.4.11 |
| Live dashboard and Project pages | Scheduled and event-driven updates could interrupt reading. Activity dots pulsed indefinitely. | Pause and resume controls sit beside the status. Dots stop pulsing after three cycles and keep a text label. | 2.2.2 |
| Project overview, Plan, Session, ADR list and detail | Wide tables and code blocks could be difficult to scroll by keyboard. Some table headings and Markdown checkboxes lacked descriptive labels. | Named regions become keyboard stops when they overflow. Tables have names, task positions have a descriptive header, and Markdown tasks expose their state as text. The current ADR filter remains a link. | 1.3.1, 1.4.10, 2.1.1, 2.4.3, 4.1.2 |

The home page pauses polling and its elapsed-time display. A Project keeps the Event stream running so access loss can still hide the page. Pausing defers new automatic refreshes. A refresh already in flight can finish, and navigation still loads the chosen view. Resuming a Project requests a fresh snapshot. The home page catches up if its normal refresh interval has elapsed.

The [CLI output layer](../apps/cli/src/output.ts) writes line-oriented text and offers JSON output. Warnings include a text prefix. [Device login](../apps/cli/src/commands/login.ts) prints the verification URL, code, expiry and cancellation instructions. This was a source review of terminal output. Screen reader behavior in specific terminals remains untested.

## Verification and remaining checks

[Playwright accessibility tests](../apps/web/test/e2e/accessibility.spec.ts) run axe's WCAG A and AA rules in Chromium at 1280 CSS pixels in light mode and 320 CSS pixels in dark mode. They also check page width at 320 pixels with increased line, paragraph, letter and word spacing. Two-dimensional tables and preformatted code can scroll locally. The fixtures include an empty dashboard, populated and filtered views, a Plan with Markdown tasks and code, a Session, and a reserved ADR. The [ADR flow](../apps/web/test/e2e/adr-flow.spec.ts) exercises published documents and filtering.

Browser tests exercise the skip links, theme switch, tabs, filters, keyboard scrolling, focus after actions, and pause and resume. The [live update tests](../apps/web/test/e2e/dashboard-live.spec.ts) include membership removal while paused. See the [README](../README.md) for the database and browser setup.

These checks cannot establish conformance. Before making a conformance claim, test the following with assistive technology and representative users.

- With NVDA and Firefox and with VoiceOver and Safari, navigate by heading and landmark. Check announcements after filtering, approving or denying a device, reconnecting and losing access.
- At 200% text size and 400% browser zoom, follow the full keyboard route from sign-in to a task or ADR. Check focus visibility, reading order and local table scrolling with long user-authored content.
- In forced colors and with touch or voice input, verify theme and current-selection indicators, link names and target spacing.
- Complete the real GitHub and CLI sign-in handoff, including pasting a code, expiry and retry. Code expiry is unchanged and needs a separate timing review against 2.2.1.
