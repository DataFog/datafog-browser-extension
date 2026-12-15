# Optional usage counts

Sharing starts off, including for existing installations. Enable or disable it in **Settings → Privacy**. It is a local profile preference, separate from the vault and detection rules. It never syncs. A vault reset does not change this preference. Opting out erases pending counts and milestone state and aborts outstanding uploads. Counts already received cannot be identified or withdrawn individually.

## What a report contains

A report contains one fixed event name and one integer, such as `pdf_processed:3`. The extension sends no prompt, document, filename, page address, site, finding type, matched value, vault entry, error detail, user or installation ID, or timestamp in that payload. Chrome supplies the extension origin and normal HTTP headers. Cloudflare processes network metadata including the IP address in transit. The collector does not save it to the counts database.

Only opted-in activity contributes to counters. Incognito tabs are excluded. During installation a session-only first-run flag distinguishes a new welcome from an update. Before consent there is no event history or upload. Once enabled, local storage holds pending counts, milestone flags and up to five recent PDF processing times to test a rolling 30-day window. Each PDF check and scheduled flush discards expired times. Reaching six clears the times.

The first flush is scheduled after five to seven hours and then every six hours while Chrome runs. Empty batches make no requests. The worker drains pending counts before sending over HTTPS, omits credentials and referrers and refuses redirects. Counts are capped at 100 per event per batch. Offline or interrupted uploads are dropped. A browser restart can delay reporting.

## How to interpret the dashboard

| Counter                     | Counted action                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Extension installed         | Opt-in during a fresh install's welcome session. Later opt-in from Settings never backfills acquisition.          |
| Onboarding completed        | Finish setup by closing the final step or choosing a destination, once per consent period.                        |
| First successful masking    | First confirmed change to a draft or delivery of masked PDF text per consent period.                              |
| PDF processed               | First successful preview for each PDF review. Opening the same file again starts another review.                  |
| PDF review completed        | First successful copy or insertion for that review.                                                               |
| Manual mask applied         | Confirmed output that includes at least one manually chosen mask.                                                 |
| Automatic finding dismissed | Confirmed review that keeps at least one automatic finding. A Keep choice may be intentional.                     |
| Reversible masking used     | Confirmed output with at least one reversible mask.                                                               |
| Restoration completed       | Explicit show or copy that successfully restores original values.                                                 |
| Sixth PDF within 30 days    | First time six PDF reviews reach preview within a rolling 30 days per consent period.                             |
| Processing error            | Failed user-initiated processing. Excludes passive checks, stale work, cancellations and denied clipboard writes. |

The local first-run, activation and PDF thresholds do not identify people. A single output can increment several counters. One manual-mask action can cover multiple values. The dashboard shows aggregate activity by UTC day of receipt. It cannot measure unique users, establish a conversion funnel or diagnose individual errors. Clients can drop or spoof reports. Use these trends as directional evidence.

See the [Cloudflare runbook](../cloudflare/README.md) for access, queries and retention. Live totals cover 90 UTC days. Recovery history can outlast that window.
