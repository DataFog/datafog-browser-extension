# Releasing

A maintainer chooses a version and pushes a protected `vX.Y.Z` tag.
That tag starts full CI, a public GitHub release and a Chrome Web Store
submission. Google publishes the update automatically after approval.

## One-time Chrome Web Store setup

1. Follow [Google’s API setup](https://developer.chrome.com/docs/webstore/using-api)
   for the account that manages [datafog](https://chromewebstore.google.com/detail/datafog/akphlokfbhdginhphckjjngihgjlbfcm).
   Enable the Chrome Web Store API and obtain an OAuth client and refresh
   token with the `https://www.googleapis.com/auth/chromewebstore` scope.
   The workflow targets the existing listing. Keep the publishing account
   and its credentials separate from extension builds.
2. Create the GitHub Actions environment `chrome-web-store` in repository
   settings. Under deployment branches and tags, allow only tags matching
   `v*`. Keep the repository’s `release-tags` ruleset in force.
3. Add the environment variable `CWS_PUBLISHER_ID` from the Developer
   Dashboard’s publisher settings. Add three **environment secrets** named
   `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN`.
   Keep these values out of repository files and logs. Only the submission
   step uses them. Missing configuration fails that job after GitHub publication.

## Sidebar release notes

For an announcement, add this optional block under `## [Unreleased]` in
`CHANGELOG.md`. Put other changes under a separate level-three heading.
These highlights also appear in the GitHub release notes.

```md
### What's new

#### Redact right in your chat.

- Review highlighted details without leaving your draft.
- Choose Mask, Redact or Keep in both chats and PDFs.

### Other changes

- Additional fixes go here.
```

Use one short plain-text headline (up to 60 characters) and one to three
plain-text bullets (up to 160 characters each). CI validates and bundles
the highlights during packaging. Restart watch mode after editing the changelog.
An unreleased block displays the beta's `version_name` or “Preview” locally.
When preparing the version below, move the block with the rest of the section.
The tag check rejects a pending announcement. The dated heading supplies the
published version automatically.

For a quiet release, omit the block. The previous highlights stay accessible
and readers who have seen them won't get a new notification.

## Prepare the release

1. In a PR, set the new version in `manifest.json` and `package.json`
   (`npm version <version> --no-git-tag-version` updates `package.json` and
   its lock file). Rename `## [Unreleased]` in `CHANGELOG.md` to
   `## [<version>] - YYYY-MM-DD`, and add an empty `## [Unreleased]` above it.
   Label the PR `no-changelog`, with `Changelog exemption: Release <version>.`
2. Confirm the version is higher than every published Store version.
   Check the listing, permission justifications, privacy disclosures and any
   outstanding submissions in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole/).
   The API submits the current listing along with the package. Coordinate
   dashboard edits and finish any prior review before tagging.
3. Run the local checks with Node 24. These commands make no Store requests.

   ```sh
   npm ci
   node scripts/check-release.mjs --tag v<version>
   npm test
   npm run package
   unzip -tq release/datafog-<version>.zip
   ```

   The package and integrity check require `zip` and `unzip`.
   The Store tests use simulated OAuth, upload and review responses.

## Tag and verify

After the release PR merges, choose the exact commit on `main` to ship.
A later documentation-only commit is fine if the version and release notes
still match. Replace the example values before running these commands.

```sh
git fetch origin main --tags
git merge-base --is-ancestor <commit> origin/main
git tag v<version> <commit>
git push origin refs/tags/v<version>
```

In **Actions → Release**, verify the following steps.

1. The tag points to a commit on `main`. Its version matches the extension
   manifest, package, lockfile and a dated, nonempty changelog section.
2. The tagged commit runs [CI](.github/workflows/ci.yml) again, including
   audits, formatting, lint, type checks, build, unit tests and all four
   shards of Chrome on Linux, macOS and Windows and Edge on Windows.
   Missing, skipped or failed release tests block publication.
3. The workflow builds the ZIP, checks its integrity and root manifest,
   then publishes it with the changelog section on GitHub.
4. The Store job downloads that release asset and checks its SHA-256 against
   the original build. It uploads the same bytes and requests
   [normal review with automatic publication](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish).
   `PENDING_REVIEW` means Google has received the submission. Confirm the
   version and eventual approval in the dashboard.

## Recover from a failure

- **Before GitHub publication**, rerun failed jobs for transient errors on
  the same tag. For a code fix, merge a correction and use a new version.
  Never move a published tag.
- **After GitHub publication**, keep the release and its ZIP. Check the
  dashboard before retrying, especially after a timeout. If the version is
  pending review, staged or published, avoid a second submission.
- **If nothing was submitted**, correct configuration or listing issues and
  rerun only the failed Store job. If the upload already succeeded, verify the
  draft version and complete the existing submission in the dashboard.
  For manual recovery use the ZIP from that GitHub release. Avoid simultaneous
  dashboard uploads while a release is running.
