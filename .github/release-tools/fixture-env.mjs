// A Git hook or rebase can export GIT_DIR, GIT_INDEX_FILE and other overrides
// that defeat cwd isolation. Fixtures must never target the invoking checkout.
export function fixtureEnv(home) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
  };
}
