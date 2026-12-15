#!/usr/bin/env bash
# Run after prepare.mjs --write, in a dedicated checkout of main.
set -euo pipefail
branch=release-please--main
ref=refs/heads/$branch
version=${1:?Expected the proposed numeric version}
node scripts/check-release.mjs --tag "v$version"
title="chore: release $version"
body="Release $version from main. Review the dated changelog, optional feature announcement and telemetry allowlist. Check the collector is ready before shipping. GitHub may require a maintainer to approve the checks on a bot-created PR.

Merging through the queue starts the release after main CI passes. Store publication remains manual.

Changelog exemption: Release $version."

# Never refresh a draft from an older CI run or overwrite manual changes.
main=$(git ls-remote origin refs/heads/main | cut -f1)
if [[ $main != "$(git rev-parse HEAD)" ]]; then
  echo "A newer main commit has superseded this proposal."
  exit 0
fi
old=$(git ls-remote origin "$ref" | cut -f1)
bot='41898282+github-actions[bot]@users.noreply.github.com'
if [[ -n $old ]]; then
  git fetch --no-tags origin "$ref"
  if [[ $(git rev-parse FETCH_HEAD) != "$old" || $(git show -s --format=%ae "$old") != "$bot" ||
        $(git show -s --format=%s "$old") != 'chore: release '* ]]; then
    echo "Release branch was edited outside automation. Inspect it before retrying." >&2
    exit 1
  fi
fi

git add -- manifest.json package.json package-lock.json CHANGELOG.md \
  src/usage-schema.ts src/feature-release.json next-feature.json
git diff --cached --check
if [[ -z $old || $(git rev-parse "$old^") != "$main" ]] || ! git diff --cached --quiet "$old"; then
  git -c user.name='github-actions[bot]' -c user.email="$bot" commit -m "$title"
  git push "--force-with-lease=$ref:$old" origin "HEAD:$ref"
fi

# Find only this repository's draft. Leave its review state alone on refresh.
number=$(gh pr list --state open --base main --head "$branch" --json number,isCrossRepository \
  --jq '.[] | select(.isCrossRepository == false) | .number')
if [[ -n $number ]]; then
  gh pr edit "$number" --title "$title" --body "$body" --add-label no-changelog
else
  gh pr create --draft --base main --head "$branch" --title "$title" --body "$body" --label no-changelog
fi
