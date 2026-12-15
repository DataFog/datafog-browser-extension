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

3. After the PR merges, tag the merge commit and push the tag. The merge
   queue has already run the macOS tests on that commit, unless only
   documentation changed:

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

   If macOS CI didn't run or pass on that commit, the workflow stops before
   publishing. Run it on the tag, then rerun the Release workflow:

   ```sh
   gh workflow run ci.yml --ref v<version> -f target=macos-chrome
   ```
