# Releasing

Releases are made by the maintainers.

1. In a PR, set the new version in `manifest.json` and `package.json`
   (`npm version <version> --no-git-tag-version` updates `package.json` and
   its lock file). Rename `## [Unreleased]` in `CHANGELOG.md` to
   `## [<version>] - YYYY-MM-DD`, and add an empty `## [Unreleased]` above it.
   Label the PR `no-changelog`, with `Changelog exemption: Release <version>.`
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
   section. Upload the zip from the release to the Chrome Web Store developer
   dashboard.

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
