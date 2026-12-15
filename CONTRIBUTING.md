# Contributing

Contributions are welcome. Each pull request describes:

- **Summary:** what the change does, in a sentence or two.
- **What changed:** the main changes, file by file or feature by feature.
- **Why:** the problem it solves or the reason for it.
- **Limitations:** anything it leaves out or doesn't handle, if any.

It also follows the [changelog policy](#changelog).

Keep commits atomic. Use `feat:` for a feature, `fix:` for a bug fix and
`!` after the type or scope for a breaking change. Use `chore:` for
housekeeping. These subjects drive the [release PR](RELEASING.md).
Keep the release signal when squashing. The release PR updates the version.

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

To try the badge without a chat site, serve `harness/` (for example
`python3 -m http.server --directory harness`) and open `harness.html`.

## Code map

- `src/site.ts`: each chat site's profile, with its chat box, send button,
  answers and badge size. Adding a site means adding a profile there and its
  host to `manifest.json`.
- `src/content.ts`: watches the chat box and scans 400 ms after typing stops,
  or right away on paste. `src/badge.ts` draws the circle and draft popup in a shadow root. `src/page.ts` watches for sends and attached files.
- `src/background.ts`: the service worker. It opens the offscreen document and
  passes requests to it with the current settings.
- `src/offscreen.ts`: runs DataFog Core. `src/detect.ts` builds Core's scan
  settings, and `src/model.ts` runs the name and address model in a Worker.
- `src/vault.ts` and `src/device.ts`: the encrypted vault, through FogVault and
  Core's adapter, and the automatic local device key.
- `src/panel.ts`: saved originals and the settings shortcut in the sidebar.
  `src/originals.ts` owns independent answer controls and local original display.
- `src/options.ts`, `src/rules.ts` and `src/settings.ts`: the settings page, rule lists and stored
  settings.

Keep prompt text and documents local and values out of logs and errors.
The only usage requests allowed are the [opt-in counters](docs/usage-counts.md)
in the service worker. Keep payloads within the [shared schema](src/usage-schema.ts).
The only optional field is an approved public extension version for reliability
counts. Never attach user, device, installation or build identifiers.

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

Pull requests run them in Chrome on Linux. The merge queue adds Windows
and Edge, and macOS runs after each merge to `main`. Documentation-only
changes skip them. `npm run test:e2e:report` opens the last local report.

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
