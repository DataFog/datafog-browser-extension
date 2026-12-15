# Releasing

## The release PR

After a push to `main` passes CI, including both macOS shards, the final
job uses [Release Please](https://github.com/googleapis/release-please)
to read non-merge commits since the latest numeric tag. The largest change
determines one version for the entire batch.

| Commit                                                 | Example change from 1.3.0 |
| ------------------------------------------------------ | ------------------------- |
| `fix:`, `perf:`, `deps:`                               | 1.3.1                     |
| `feat:`                                                | 1.4.0                     |
| `feat!:` or a `BREAKING CHANGE:` footer                | 2.0.0                     |
| Only housekeeping, tests, documentation or refactoring | No release                |

The first redesign release targets 1.4.0. For an explicit version, add a
`Release-As: 1.4.0` footer after a blank line in a conventional commit,
substituting the desired higher version. The newest footer takes precedence
until the next tag. Preserve it and the appropriate commit type when squashing.
Keep user-facing release notes under `## [Unreleased]` in `CHANGELOG.md`.

1. The workflow opens or refreshes a single draft from `release-please--main`.
   It updates the extension manifest, package, lockfile, approved release
   list and dated changelog using the reviewed entries. An empty changelog
   or a full 16-version list stops generation. Check retention and adoption
   before retiring any entry. Put corrections on `main` so they survive
   regeneration. The job refuses to replace a human commit on the bot branch.
2. Review the proposed version and notes. GitHub may prompt a maintainer to
   [approve CI runs on automated PRs](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
   For opt-in comparisons, deploy the approved schema from the candidate
   using the [Worker rollout order](cloudflare/README.md#test-and-deploy)
   and verify privacy disclosures. Keep the draft open until ready.
3. Mark the PR ready and merge through the queue. The release job never
   approves or merges it. The merge must retain the generated
   `chore: release X.Y.Z` commit. After main CI passes the workflow tags
   that exact commit on main and explicitly dispatches Release on the tag.
4. Release checks versions, changelog, ancestry, macOS CI and dependencies,
   builds the clean ZIP, rehearses vault compatibility and publishes the
   GitHub release. If staged submission is disabled, upload the release ZIP
   to the existing Store listing and select deferred publication. In either
   case a maintainer publishes the reviewed version in the Store dashboard.

GitHub Actions must be allowed to create pull requests at both organization
and repository level. The default token stays read-only. The main-only
release job requests write access to repository contents, pull requests
and workflow dispatch. Its planner dependencies are isolated from the
extension in `.github/release-tools`.

## Feature announcements

The PDF demo is already scoped to 1.4.0. To queue a different announcement,
edit `next-feature.json` in a feature PR. Only the next minor or major release
consumes this file. Supply a short summary and optionally a local clip
(`upload`, `replace`, `originals` or `copy`) and its label.

```json
{
  "summary": "Switch from Preview to Original to mark text in a PDF.",
  "clip": "upload",
  "label": "See how to mask a PDF"
}
```

Use `{}` to leave the queue empty. Without a matching note, updates are
silent. The first visible sidebar claims the note once after an upgrade.

## Preview locally

In a full checkout with tags and Node 24, run the planner without writing files.

```sh
npm ci --prefix .github/release-tools --ignore-scripts
npm test --prefix .github/release-tools
node .github/release-tools/prepare.mjs
```

In a disposable clean checkout, append `--write` to generate a proposed diff.
On the release PR, after `npm ci`, check and package the candidate.

```sh
node scripts/check-release.mjs --tag "v$(node -p 'require("./manifest.json").version')"
DATAFOG_RELEASE=1 npm run package
```

This creates `release/datafog-<version>.zip` with no development label. It
needs the `zip` and `unzip` commands. For internal testing, ordinary
`npm run package` instead gives the ZIP and Settings a label such as
`1.3.0-dev.acae245`. A source snapshot without Git uses `dev.local`.
Chrome uses the numeric version for updates. The label identifies the
checkout commit, so uncommitted changes do not get a unique label.

## Recover a stopped release

When a main run fails, fix the cause and rerun it on the original commit.
If the tag already exists, confirm it points at the approved merge and check
for an existing release before retrying. The planner never moves a published
tag. If dispatch failed after tagging, run the Release workflow on that tag.

```sh
gh workflow run release.yml --ref v<version>
```

If the macOS checks on the tagged commit are missing, run
`gh workflow run ci.yml --ref v<version> -f target=macos-chrome` first.
If a GitHub release already exists and only Store submission failed, follow
the staged submission instructions below.

## Rehearse an upgrade

Before publishing a GitHub release, the workflow verifies the SHA-256 digest
of the v1.3.0 baseline and loads both ZIPs in a disposable Chrome profile.
It checks a synthetic encrypted original, an existing preference, onboarding
completion and disabled sharing. It also checks that the old code can restore
both the old and new originals after a simulated rollback. This exercises
local persistence across restarts, without connecting to a Store account.

To repeat the check after packaging, run the following from the project root.

```sh
gh release download v1.3.0 --pattern datafog-1.3.0.zip --dir release/baseline
node scripts/check-upgrade.mjs release/baseline/datafog-1.3.0.zip "release/datafog-$(node -p 'require("./manifest.json").version').zip"
```

When updating the compatibility baseline, change the download tag, filenames
and pinned digest together. Keep coverage of older readable storage formats.

## Enable staged Store submissions

This optional job requires an existing Store listing. It downloads the exact
GitHub release ZIP, compares its digest with the tested package, uploads it
and requests [staged review](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish).
Google approval leaves publication in the developer dashboard.

1. Follow [Chrome Web Store API setup](https://developer.chrome.com/docs/webstore/using-api)
   for the publisher account. Enable v2 and obtain OAuth credentials with
   the `https://www.googleapis.com/auth/chromewebstore` scope.
2. In GitHub, create a `chrome-web-store` environment. Restrict deployments
   to protected release tags matching `v*` and require maintainer review.
   Set environment variables `CWS_PUBLISHER_ID` and `CWS_ITEM_ID` for the
   existing listing. Add environment secrets `CWS_CLIENT_ID`,
   `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN`. Keep them out of local files,
   reports and extension builds.
3. Set the **repository** Actions variable `CWS_STAGE_ENABLED` to `true`
   after verifying the listing and access controls. Leave it unset for
   GitHub-only releases. The job runs on a release tag after the GitHub
   release succeeds. Avoid concurrent uploads through the dashboard.
4. Confirm the version, permission warnings, privacy disclosures and review
   status in the Store dashboard. Publish manually when ready. On failure
   inspect the listing first. A submission may already be in review or
   staged. Only rerun the failed job if nothing was submitted.

## Emergency fixes and rollback

Stop increasing a partial rollout if protection, restoration or vault access
regresses. Pause further releases and record the affected versions without
capturing user content. For a safe prior build, use the Store dashboard's
[rollback](https://developer.chrome.com/docs/webstore/rollback) and verify
the resulting version. A rollback changes code, not saved data. If the
previous code cannot read current data, ship a compatible fix instead.
Never uninstall the extension to recover a vault.

For a fix, pick a version higher than all published versions including any
Store-generated rollback number. Run the same checks, submit for review and
publish manually after approval. Verify masking and restoration on synthetic
data before resuming rollout. Check Store adoption and aggregate processing
errors as updates reach idle browsers.
