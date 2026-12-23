# Contributing

Contributions are welcome. Each pull request describes:

- **Summary:** what the change does, in a sentence or two.
- **What changed:** the main changes, file by file or feature by feature.
- **Why:** the problem it solves or the reason for it.
- **Limitations:** anything it leaves out or doesn't handle, if any.

It also follows the [changelog policy](#changelog).

## Setup

You need Node.js 24 (see `.nvmrc`) and Google Chrome.

```sh
npm ci
npm run build
```

`dist/` is the extension. To load it, open `chrome://extensions`, turn on
**Developer mode**, choose **Load unpacked** and select `dist/`. After a
rebuild, click the extension's reload button there and reload the chat tab.
`npm run watch` rebuilds on each change.

## Code map

- `src/site.ts`: each chat site's profile, with its chat box, send button,
  answers and badge size. Adding a site means adding a profile there and its
  host to `manifest.json`.
- `src/content.ts`: watches the chat box and scans 400 ms after typing stops,
  or right away on paste. `src/editor-edits.ts` reads and edits rich-text and
  textarea composers. `src/badge.ts` (with `src/badge-styles.ts` and
  `src/badge-preview.ts`) draws the circle and draft popup in a shadow root. `src/page.ts` watches for sends and attached files.
- `src/background.ts`: the service worker. It opens the offscreen document and
  passes requests to it with the current settings.
- `src/offscreen.ts`: runs DataFog Core. `src/detect.ts` builds Core's scan
  settings, and `src/model.ts` runs the name and address model in a Worker.
- `src/vault.ts`, `src/vault-pdf.ts`, `src/vault-shared.ts`, and `src/device.ts`:
  the encrypted vault, PDF batch reservation, shared workspace helpers, and the
  automatic local device key.
- `src/panel.ts`: saved originals and the settings shortcut in the sidebar.
  `src/pdf-panel.ts` and `src/pdf-session.ts` run PDF review and chunk
  scanning. `src/originals.ts` owns independent answer controls and local
  original display.
- `src/options.ts`, `src/rules.ts` and `src/settings.ts`: the settings page, rule lists and stored
  settings.

Keep prompt text and documents local and values out of logs and errors.
The only usage requests allowed are the [opt-in counters](docs/usage-counts.md)
in the service worker. Never attach properties or identifiers to them.

## Tests

Run these before opening a PR:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

The browser tests load the built extension into Google Chrome and check each
site against a stand-in page, so they need no accounts:

```sh
npx playwright install chrome
npm run test:integration
```

The PDF 112 tests use fixtures from
[datafog-test-fixtures](https://github.com/DataFog/datafog-test-fixtures).
Clone it next to this repo, or set `DATAFOG_FIXTURES` to its path; without
it, those tests skip.

Pull requests run them in Chrome on Linux. The merge queue adds Windows,
macOS, and Edge, and a nightly run repeats them all on `main`.
Documentation-only PRs and merge groups skip browser tests. Release tags
always run the full suite, even after a documentation-only change.
`npm run test:e2e:report` opens the last local report.

## Inline performance

To benchmark inline review, run the following after building on an idle machine.

```sh
DATAFOG_BENCHMARK=1 npx playwright test e2e/inline-latency.spec.ts --workers=1
```

The Chrome fixture confirms 200 email detections and measures 200 presses
each for Mask, Redact, Keep, Next and Previous. Each has a separate ordinary typing
pass in the same composer (m, r, Space, n or p). Backspace restores
the draft between characters. Delays vary across frame phases. Each test
saves its samples under the Playwright output directory.

The processing budgets are 2 ms at p50, 5 ms at p95 and 10 ms at p99.
Chrome tracing measures time in content script callbacks between keydowns,
excluding initial detection and final Apply. Keydown to compositor feedback
is a separate presentation proxy. Visible response targets are p50 of
10 ms at 120 Hz, and p50 of 16.7 ms and p95 of 33 ms at 60 Hz. Verifying
physical display latency requires separate hardware measurements.

A separate typing test appends the same 200 characters with the extension
enabled, then uninstalls the test build in its isolated profile and reloads
the fixture. It checks for zero content script callbacks in the unloaded
pass. The target is at most 2 ms of additional median typing latency.

### Reporting and enforcement

Run `node scripts/inline-benchmark.mjs` after `npm run build` for the CI report
and raw samples in `.playwright/inline-benchmark/`. Optionally set
`DATAFOG_MAIN_BUILD_ROOT` to a second build's parent directory containing
`dist/`. The same fixture runs both builds sequentially on one worker.

Only pull requests targeting `main` that can affect the chat box run
automated benchmarks. `scripts/inline-timing-paths.mjs` lists the files that
count, and a unit test fails if the chat page loads one that isn't listed.
Linux Chrome measures the PR head and its exact base SHA. A base without
inline review can still provide typing data. Missing, mismatched or invalid
pairs are marked unavailable. Merge queue, nightly, manual and release runs
keep their ordinary checks without running performance benchmarks.

The read-only CI job always writes a job summary. Once the publisher is
on the default branch, its separate `workflow_run` job updates one bot
comment on the matching open PR. It checks the current head and source
repository and formats numeric results from a bounded JSON artifact.
The publisher uses trusted default-branch code only. If the PR cannot be
verified or GitHub denies comments, use the CI job summary.

The PR comment compares the median processing time of each action with
the same action on main. The visible response table compares the median
frame estimate, and typing compares the additional median latency when
main's overhead is positive. Red means at least one target was exceeded.
Yellow means the median increased by more than 10% within budget. Green
means the measured targets were met without that increase. A white circle
identifies unavailable measurements or comparisons. Expand the methodology
for the paired samples, refresh rates, deltas and workflow link.

1. On rollout, record the first reporting day in the repository Actions
   variable `DATAFOG_PERF_ROLLOUT` as a UTC date (`YYYY-MM-DD`). Leave
   `DATAFOG_PERF_ENFORCE` unset. Reporting works with both variables unset.
   Missing or malformed rollout dates keep reporting nonblocking.
2. Review at least 14 days of Actions job summaries and `inline-timing-*`
   artifacts. CI keeps `benchmark.json` and `summary.md` for 30 days. Compare
   each OS, browser and frame rate separately. Check coverage and outliers,
   then reproduce persistent misses on an idle machine before opting in.
3. Set `DATAFOG_PERF_ENFORCE=true` only after reviewing the baseline.
   Enforcement starts no earlier than 14 days after the recorded date
   (for example, December 17 UTC permits enforcement on December 31 UTC).
   Only two valid misses of the same processing or added typing budget in
   the same job can fail the required check. Main deltas and physical
   display targets are informational. Unset the opt-in to resume reporting
   only. Setup errors and unavailable samples never trigger a regression.

## Changelog

A PR that changes what users see, such as behavior, settings, permissions or
supported sites, adds a short entry under `[Unreleased]` in `CHANGELOG.md`.
Describe the change for users, not the commits. CI checks for the entry:

```sh
node scripts/check-changelog.mjs --base origin/main
```

A PR with no user-facing effect, such as tests or refactoring, can skip it
with the `no-changelog` label and a line in the PR description:

```text
Changelog exemption: Adds tests without changing extension behavior.
```

Dependabot's dependency updates are exempt automatically. When one changes
what users see, such as a Core update with better detection, add an entry by
hand.

## Maintainers

Releases are made by the maintainers. See [RELEASING.md](RELEASING.md).
Maintainers can also run a live suite against chatgpt.com. See
[LIVE-TESTS.md](LIVE-TESTS.md).

## Reporting problems

Email bugs and security issues to help@datafog.ai. See
[SECURITY.md](SECURITY.md) for what counts as a vulnerability.
