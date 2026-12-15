# Releasing

Releases are made by the maintainers.

1. In a PR, set the new version in `manifest.json` and `package.json`
   (`npm version <version> --no-git-tag-version` updates `package.json` and
   its lock file). Rename `## [Unreleased]` in `CHANGELOG.md` to
   `## [<version>] - YYYY-MM-DD`, and add an empty `## [Unreleased]` above it.
   Label the PR `no-changelog`, with `Changelog exemption: Release <version>.`

   For a feature announcement, update the exact version, short summary and
   optional bundled demo in [release-note.ts](src/release-note.ts). Omit
   entries for routine fixes. Fresh installs use the welcome tour.

   For opt-in release comparisons, prepend the approved public version in
   [usage-schema.ts](src/usage-schema.ts) and verify the privacy disclosures.
   Follow the [migration and deployment order](cloudflare/README.md#test-and-deploy)
   before shipping. An unlisted build reports unversioned counts.

2. Check it locally:

   ```sh
   node scripts/check-release.mjs --tag v<version>
   npm run package
   ```

   `npm run package` writes `release/datafog-<version>.zip`, and needs the
   `zip` command, as on macOS and Linux.

3. After the PR merges, wait for CI on the merge commit to pass on macOS,
   which runs only after merges to `main`. Then tag the merge commit and push
   the tag:

   ```sh
   git switch main && git pull --ff-only
   git tag v<version>
   git push origin v<version>
   ```

4. The Release workflow checks the tag against the versions and changelog,
   checks that macOS CI passed on the tagged commit, runs the checks, and
   publishes a GitHub release with the zip and that version's changelog
   section. If staged submission is disabled, upload the release ZIP in the
   Store dashboard and select deferred publishing. Otherwise check the
   staged submission job below. Always review the listing before publishing.

   If macOS CI hadn't passed, the workflow stops before publishing. Once it
   passes, rerun the Release workflow. If the macOS run was cancelled, such as
   by a newer merge to `main`, run it on the tag, then rerun the Release
   workflow:

   ```sh
   gh workflow run ci.yml --ref v<version> -f target=macos-chrome
   ```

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
