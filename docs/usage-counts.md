# Optional usage counts

Sharing starts off, including for existing installations. Enable or disable it in **Settings → Privacy**. It is a local profile preference, separate from the vault and detection rules. It never syncs. A vault reset does not change this preference. Opting out erases pending counts and milestone state and aborts outstanding uploads. Counts already received cannot be identified or withdrawn individually.

## What a report contains

A report contains one fixed event name and one integer, such as `pdf_processed:3`. Reliability counters can also include the public extension version, such as `pdf_processed:3:1.3.0`. The extension sends no prompt, document, filename, page address, site, finding type, matched value, vault entry, error detail, user or installation ID, or timestamp in that payload. Chrome supplies the extension origin and normal HTTP headers. Cloudflare processes network metadata including the IP address in transit. The collector does not save it to the counts database.

Only opted-in activity contributes to counters. Incognito tabs are excluded. When Chrome reports a new install, the first-run marker in session storage holds a 24-hour deadline. It expires with the browser session or clears when a sharing choice is recorded. Before consent the extension keeps no usage history and sends no reports.

After first-run opt-in, the unexpired deadline stays in local storage until the first mask or the first scheduled flush after it expires. The worker also keeps the current active UTC day until the next day’s activity or flush, milestone flags, pending counts and up to five recent PDF processing times. Each PDF check and scheduled flush discards times outside the rolling 30-day window. Reaching six clears the times. No dates, deadlines or times appear in the payload.

The first flush is scheduled after five to seven hours and then every six hours while Chrome runs. Empty batches make no requests. The worker drains pending counts before sending over HTTPS, omits credentials and referrers and refuses redirects. Counts are capped at 100 per event per batch. Offline or interrupted uploads are dropped. A browser restart can delay reporting.

## Release health

Only masking actions, PDF previews and deliveries, restorations, processing errors and the four error categories can carry a version. The extension records a release from a [short approved list](../src/usage-schema.ts) alongside the pending counts. At upload it checks that [Chrome reports a normal installation](https://developer.chrome.com/docs/extensions/reference/api/management#method-getSelf) with the same version. This check runs locally and needs no new permissions. An unrecognized release, unpacked build, mixed queue or missing installation information leaves these counts unversioned. The version field is cleared along with the batch. The extension sends no extra requests.

The dashboard compares daily subtotals and period totals within each metric. Each row uses a shared vertical scale. An error count alone cannot indicate how frequently operations fail. Different releases may have different levels of use, and successful actions and failures do not map one-to-one. The optional Version adoption table shows separate Store aggregates with read-only access. Without that connection, use the [Chrome Web Store version distribution chart](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle). Small totals can expose activity in a release group, so keep the dashboard private.

## How to interpret the dashboard

| Counter                     | Counted action                                                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extension installed         | Opt-in during a fresh install's welcome session. Later opt-in from Settings never backfills acquisition.                                                                                                 |
| Onboarding completed        | Finish setup by closing the final step or choosing a destination, once per consent period.                                                                                                               |
| First successful masking    | First confirmed change to a draft or delivery of masked PDF text per consent period.                                                                                                                     |
| Successful masking actions  | One per successful draft mask or delivered masked PDF approval. An action can cover several values. Reusing the same PDF approval does not count twice.                                                  |
| First mask within 24 hours  | First successful mask strictly before the 24-hour deadline for a fresh install with welcome consent. Later opt-ins and upgrades never start this timer.                                                  |
| Active profile days         | One per UTC day per consent period with a successful mask, PDF preview or delivery, confirmed Keep of an automatic finding, or explicit restoration. Setup, errors and background checks do not qualify. |
| First PDF processed         | First successful PDF preview per consent period. Earlier versions' local PDF history or sixth-PDF flag prevents counting a known repeat after an upgrade.                                                |
| PDF processed               | First successful preview for each PDF review. Opening the same file again starts another review.                                                                                                         |
| PDF review completed        | First successful copy or insertion for that review.                                                                                                                                                      |
| Manual mask applied         | Confirmed output that includes at least one manually chosen mask.                                                                                                                                        |
| Automatic finding dismissed | Confirmed review that keeps at least one automatic finding. A Keep choice may be intentional.                                                                                                            |
| Reversible masking used     | Confirmed output with at least one reversible mask.                                                                                                                                                      |
| Restoration completed       | Explicit show or copy that successfully restores original values.                                                                                                                                        |
| Sixth PDF within 30 days    | First time six PDF reviews reach preview within a rolling 30 days per consent period.                                                                                                                    |
| Processing error            | Failed user-initiated processing. Excludes passive checks, stale work, cancellations and denied clipboard writes.                                                                                        |
| PDF errors                  | Failures in PDF processing, initial preview or delivery.                                                                                                                                                 |
| Masking errors              | Failed chat transformations or editor replacements.                                                                                                                                                      |
| Vault errors                | Recognized storage, key or vault failures in any workflow, including unconfirmed vault saves.                                                                                                            |
| Restoration errors          | Failed reads when explicitly showing or copying originals.                                                                                                                                               |

The processing error total includes the four categories. Each new failure contributes to one category, with known vault failures taking precedence. Older builds can contribute uncategorized errors. Neither error messages nor codes are sent.

Active profile days add up over a period. One profile active on three days contributes three, and delayed uploads can land on the same receipt day. Withdrawing and re-enabling resets local deduplication. Dashboard totals start when an updated client reports. There is no historical backfill.

The local first-run, activation and PDF thresholds do not identify people. A single output can increment several counters. One manual-mask action can cover multiple values. The dashboard shows aggregate activity by UTC day of receipt. It cannot measure unique users, establish a conversion funnel or diagnose individual errors. Clients can drop or spoof reports. Use these trends as directional evidence.

See the [Cloudflare runbook](../cloudflare/README.md) for access, queries and retention. Live totals cover 90 UTC days. Recovery history can outlast that window.
