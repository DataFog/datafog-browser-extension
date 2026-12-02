/**
 * The toolbar popup on sites where the side panel doesn't open: unsupported
 * sites, and supported ones that checking is turned off for.
 */

import { followTheme } from "./theme";

followTheme(document.documentElement);

document
  .getElementById("unavailable-settings")!
  .addEventListener("click", () => {
    void chrome.runtime.openOptionsPage();
    window.close();
  });
