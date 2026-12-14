# Live tests

Maintainers can run a live suite against chatgpt.com with a ChatGPT test
account. It's optional and doesn't run in CI:

```sh
npm run test:live:auth -- --keep-open
npm run test:e2e:live
```

The first command is optional when you already have a signed-in Chrome exposing a localhost debugging endpoint. To use that existing browser, set `CHATGPT_CDP_ENDPOINT=http://127.0.0.1:9333` (use its actual port) and `LIVE_BROWSER_CONTEXT_ID` to the verified browser-context ID of its signed-in ChatGPT tab, then run `npm run test:e2e:live`. Obtain the ID from CDP `Target.getTargetInfo`, and confirm the chosen profile with `chrome://version` in an owned tab opened from that tab. Rediscover it after restarting Chrome; do not reuse an ID from another profile. When the live suite runs in an isolated worktree but the loaded extension belongs to another checkout, also supply `LIVE_ORIGINAL_EXTENSION_ID` and its absolute `LIVE_ORIGINAL_EXTENSION_PATH` together. The runner validates that exact pair and owns suspension/restoration once; do not wrap the hook in a second suspension helper. The runner opens test and extension-management pages through that verified profile's opener, rejects context mismatches, builds in an owned temporary directory, temporarily disables only this checkout's existing unpacked `dist/` build, preserves its vault, and restores its enabled state in `finally`. Tests install a separate disposable copy and remove only that copy afterward, including failed startup. Other datafog installations are rejected. Existing tabs are not reloaded; an older extension may need a manual tab reload after being reenabled.

For a separate sign-in profile, the first command launches installed Chrome directly. It attaches automation only after you confirm that sign-in and the editor are ready, and does not install the extension during authentication. Leave that window open for the second command. Complete any human verification yourself. If verification loops, stop rather than repeatedly relaunching; this workflow does not bypass challenges. Set `CHROME_EXECUTABLE_PATH` if Chrome is installed outside a standard location.

## Removing the old commit check

Commits no longer run the live suite. Run it explicitly when you want to test against a signed-in ChatGPT account. It can send synthetic messages.

If you previously installed the repository's live test hook, check your local setting with `git config --local --get core.hooksPath`. If it prints `.githooks` and you have no other hooks there, remove that setting with the command below. This also stops older branches from running the check and restores Git's usual hook lookup.

```sh
git config --local --unset core.hooksPath '^\.githooks$'
```
