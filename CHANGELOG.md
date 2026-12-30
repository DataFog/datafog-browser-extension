# Changelog

Notable changes to the datafog browser extension. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

- Move through a PDF one page at a time in the sidebar with the new Previous page and Next page buttons.
- The "Masked" message above the badge closes itself after 5 seconds and has a Close button. It stays open while you point at it, and Undo remains in the badge's popup.
- Redact every match of the text you select in a PDF, on all pages, with the new Redact all button. Matches already hidden inside a longer value, like a surname in a masked full name, no longer block Add text to redact.
- Selecting text in a PDF no longer shows a Mask button that couldn't be used. Redact is still there.
- Redact for selected PDF text and Mask a file stay readable when you point at them in the sidebar.
- When settings change while you review a PDF, such as after adding a flag rule, Scan again applies them without another upload and keeps your choices. Insert and Copy used to fail until you reopened the file.

## [1.5.0] - 2026-12-23

### What's new

#### Redact right in your chat.

- Click a highlight or press Ctrl + Shift + Space to review your draft. Enter applies only your choices without sending.
- Choose Mask, Redact or Keep in both chats and PDFs.
- Replay the new getting started guide from Settings → About.

### Other changes

- Undo is available as soon as your changes appear in the chat. The next check runs in the background.
- The Close and Got it buttons in What's new stay legible on hover in light and dark mode.

- Open What's new beside Settings in the sidebar to see release highlights.
- Use one toolbar for the whole draft. Mask and Redact preview immediately, and skipped details stay highlighted after you apply. Use the badge for bulk changes.
- Mask selection appears right under the text you select. The right-click menu item now says Mask selection with datafog.
- Mask saves the original in the vault, Redact replaces it without saving, and Keep leaves the text unchanged.
- The expanded review panel shows how many details will change. If you keep everything, close the review without editing your draft.
- Deleting vault data keeps your settings. They used to reset to the defaults while the settings page still showed the old choices.
- Find more of the names and addresses in a long draft in one check. Masking used to turn up new ones, so a draft could need several rounds of masking.
- Skip draft checks that newer typing has already replaced, so the badge catches up sooner in a long draft.
- Check a long draft faster after typing at the end. The model now reuses what it found in the unchanged part.
- Keep what the model found in each chat tab apart, so typing in one tab doesn't slow checks in another. It's forgotten a minute after the tab's last check.
- Canceling a PDF while it's being checked no longer affects the next one. The next PDF could show the wrong warnings or turn off Mask.

## [1.4.1] - 2026-12-16

- The larger PDF view says when text couldn't be checked and lets you insert it anyway. Insert and Copy used to look available but not work.
- Show originals keeps merged table cells and list numbering.
- Enter and Escape keep working in chat tabs that were open during an extension update. An older copy could swallow them.
- Retry vault setup cleanly after it fails partway, and keep permanent mask choices when a draft is checked again.
- Keep warning that names and addresses can't be checked if those types are turned off and back on while the model is still down.
- Check drafts for names and addresses about twice as fast. Each check ran the detection model twice on the same text.
- Include a missed city in a PDF address when a detected street line is followed by a city, state and ZIP code.

## [1.4.0] - 2026-12-15

- Mask selected text from the right-click menu. This replaces the button that appeared beside a selection.
- A PDF review has one scrollbar, and Insert into chat stays in view.
- Clicking the circle beside an empty chat box says Ready. It used to open a blank popup.
- Copy with originals keeps an answer's tables, lists, headings, links and code. Pasted text uses Markdown, and rich editors get the formatting.
- Copy with originals shows a check when it works. It used to show an alert icon.
- Show originals and Copy with originals appear again on Grok and DeepSeek. When a site's button row can't be found, they go right below the answer.
- Forgetting a saved original also removes it from Always flag, so it stops being flagged.
- Keep checking and masking a draft that holds a forgotten or unknown placeholder. One used to stop the whole check.
- Offer optional usage sharing during setup. Selecting all sensitive details leaves the sharing preference unchanged.
- Refresh all four onboarding demos and their still images. Follow a reversible mask from draft to restored answer and compare Preview with Original for a local PDF.
- Use Keep, Mask and Undo across detected and manually added PDF values before copying or inserting.
- Opt in to sharing usage counts under Settings → Privacy. Turn sharing off to erase pending reports.
- Include successful masking actions, first PDF use, active days, first-day activation and four error categories in optional usage counts.
- Select or type a phrase to mask it in the current draft. Choose Always flag to remember it for future drafts.
- Choose Reversible mask, Mask or Keep once for repeated chat values. The button shows the number of occurrences to mask.
- PDFs open in Preview in both views. After insertion, see how many originals were saved and open the Vault.
- Open the sidebar on Mask and use Vault to find saved originals or retry access.
- Manage Always allow and Always flag in Settings. Lists with more than ten entries filter as you type.
- Upgrade Core to 2.1. A remembered number no longer masks part of an amount, such as `16` in `$16.22`.
- Remove the optional Git hook that ran signed-in ChatGPT tests on every commit. Maintainers can still run the suite manually.
- Clarify that Preview, Copy preview and Insert into chat do not send a PDF or submit the draft.
- Test a gated PDF selection protocol for reversible masks. Keep it unavailable when delivery cannot be verified.
- Add a default-off experiment separating new reversible saves from persistent phrase rules.
- Add an opt-in development check that keeps placeholders visible when DataFog cannot verify which conversation received them.
- Mask one occurrence by selecting text in Original or Preview, or type a phrase to mask matches on every PDF page.
- Preserve Rampart token positions so repeated numbers and words cannot move findings onto unrelated text. Read aligned PDF columns with source-mapped detection views, retain transaction context, and join anchored street-address components. Add offline PDF masking, restoration, and evaluation coverage for issue #112; remaining model limitations are documented in the [PDF 112 report](https://github.com/DataFog/datafog-test-fixtures/blob/main/browser-extension/pdf-112/REPORT.md).

## [1.3.0] - 2026-12-09

- Upgrade to DataFog Core 2.0. Error messages show the error code and the specific failure, and CNN addresses no longer run into neighboring date or phone fields.
- Choose which types to detect at the end of onboarding, with phone detection on by default. Settings groups detection types by category.
- Mask, Reversible mask, include, or leave out every finding at once, in the chat popup or across all pages of a PDF.
- Align findings under Entity and Actions headings in the chat popup and PDF viewer.
- Continue checking the rest of a message or PDF when some values can't be checked. These values are listed and left as typed, and a held send waits for the user's decision.
- Continue checking the rest of a message or PDF when names and addresses can't be checked, such as when the model fails to load. A warning appears up front, and the model is retried shortly after.
- Continue masking when the vault can't be opened. A warning explains that Reversible mask and restoring originals are unavailable until it opens.
- Give each tab its own side panel, which opens only on supported chat sites turned on in settings.
- Show the PDF size limit before a user chooses a file.
- Keep the badge beside the chat box on pages that scroll as a whole.

## [1.2.1] - 2026-11-24

- Rampart checks names and addresses by default. LiteParse and the bundled OCRia Latin weights read embedded text and scanned PDFs on device. The DataFog CNN remains available in settings.
- Drop or choose a local PDF in the Files tab. Review highlighted findings in the sidebar or expand the document into a larger viewer.
- Add a silent onboarding demonstration of dropping a PDF and selecting findings in the document viewer.
- Switch between Original and As sent, adjust masking for individual occurrences, and undo an insertion in the chat draft.
- Scan a local PDF in the side panel, review findings by page, and insert the approved text into the current chat draft. Scanned pages and raster text in mixed documents use the bundled OCRia Latin model.
- Rename Redact to **Mask** and Replace to **Reversible mask**, and call tokens placeholders, such as **Show placeholders**.
- Keep keyboard focus in place on the welcome page when it finishes loading after you've moved on, so Enter no longer opens a new chat tab by mistake.

## [1.1.0] - 2026-11-22

- Choose Replace or Redact per finding and apply mixed batches atomically, saving only Replace originals with one Undo. Add compact aligned rows, neutral selected modes, accessible explanations and a contrasting Apply button; remove Keep as is, More and the popup sidebar shortcut. Open the sidebar from Chrome’s toolbar, with only one native brand header. Refresh onboarding clips and storyboard to match.

- Simplify Getting started to a manual slideshow with previous/next controls and dots, looping clips, and an accessible pause button. Slow the replacement demonstration to six seconds; reduced motion still shows posters until explicit playback.

- Add three short, locally bundled onboarding demos for replacing a fictional email, revealing its original, and copying it. Each clip has playback controls and a still poster; reduced motion prevents automatic playback.

- Fade restored answer values in over 140 ms when Show originals is chosen, without moving text; reduced motion disables the fade and theme updates do not replay it.

- Make held-send choices explicit with Send as is and save-before-send Apply & send, add opt-in local replacement on paste and quick Undo, and make restored answers visibly local with Show tokens and a separate Copy with originals action. Refine token/value hierarchy, dark contrast, saved-value truncation the welcome link to the current supported chat tool, and restrained transitions that respect reduced motion.

- Choose which findings Replace or Redact affects, with exact refreshed placeholder previews. Manage each saved original with Copy, a lasting allow exception, and confirmed Forget that retires its token and hides open restored displays.

- Replace sensitive draft text directly from the circle popup after saving originals in the vault, with preview, Undo and Redo. Unchecked findings remain as typed; lasting allowances live in Rules and saved-original menus.
- Show or hide originals independently in each assistant answer while preserving the chat provider's marker text.
- Access FogVault automatically and save rules and preferences encrypted. No password or credential-migration flow is exposed; missing keys preserve existing data and report an error.
- Restyle the circle, popup, answer control, sidebar and settings with the datafog "Redacted line" tokens (Night, Deck, Fog, Mist, International Orange; Geist in extension pages) and Lucide icons. Tokens show as orange pills. Undo, Redo, Close, Show originals, Add, Remove and Look up are icon buttons with the same accessible names. The encrypted store is called the vault in the interface; explanations moved behind info buttons.
- Each setting has one home. The sidebar keeps Originals and Rules, and a gear opens the settings page, which holds sites, types, holding sends, appearance, defaults, vault deletion, About and Support. The settings page no longer repeats the allow and flag lists.
- Choose System, Light or Dark under Appearance; the choice applies to the circle, popup, answer control, sidebar and settings page.
- The circle keeps the last result in view while it re-checks, with a quiet ring instead of dots, shows a small check after a clean check, pops when the count rises, and uses shorter hover text. An open popup keeps its findings, with actions paused, until the new result lands.
- A welcome page opens once on a new install: pin datafog, reload any chat tab it could not reach, then a short "You're set". Chat tabs open at install or during an update are checked right away, without a reload, using the `scripting` permission and host access to the five chat sites.

- Ship complete Lucide ISC/Feather MIT and Geist OFL notices in the extension archive; document the nonsensitive appearance bootstrap exception.
- Rename Redact to **Mask** and Replace to **Reversible mask**, and call tokens placeholders, such as **Show placeholders**.

## [1.0.0] - 2026-11-18

The first release: a Chrome extension that checks what you type into AI chat sites for sensitive data, on your device, before you send it.

### Added

- Runs on ChatGPT, Claude, Gemini, Grok and DeepSeek. Text in the chat box is checked when you pause typing, and right away when you paste.
- Finds account numbers, API keys, bearer tokens, credential URIs, credit card numbers, email addresses, JWTs, mailing addresses, names, NPIs, private keys, SSNs, street addresses and US routing numbers by default. Phone numbers, dates, ZIP codes, IP addresses and UUIDs can be turned on in the settings. Names and mailing addresses come from a small model that runs on your device.
- A badge beside the chat box, sized and rounded to match each site's chat box and staying that size as you type or resize the window, shows pulsing dots while checking and a red count when something is found. Clicking it lists the types and counts, never the values.
- **Redact** replaces each found value with its type, such as `[EMAIL]`, with **Undo** and **Redo**. **Dismiss** hides the warning until the text changes.
- **Pseudonymize** replaces each found value with a marker, such as `[[EMAIL_7KQ4ZM]]`, after you review the values and markers in the side panel, one at a time with **Mark sensitive** or all at once with **Replace all in chat box**. Each confirms what it replaced and checks the chat again. The same value always gets the same marker.
- An encrypted vault on your device keeps the originals behind markers. It locks when Chrome closes, after 15 minutes without use, or with **Lock**. **Remember this device for 30 days** unlocks it without your password, and **Delete vault** starts over if the password is forgotten.
- **Restore latest answer** shows the original values in place of the markers in the chat's latest answer, with **Hide originals** and **Copy restored answer**.
- **Always allow** values DataFog never flags, such as your own work email, and **Always flag** phrases it always finds, such as a project or client name, from the settings or the side panel. **Not sensitive** in a review skips a value while the vault is unlocked. Adding to a list confirms it, and changing either list, the types to look for or a Not sensitive choice checks open chats again right away.
- Settings to choose what to look for, grouped by how accurately each type is found, and turn checking on or off for each site. Changes save as you make them, **Restore defaults** resets everything but your lists, and the page follows your browser's light or dark theme. Its About section shows the version, the help email and a link to the [privacy policy](https://datafog.ai/privacy-policy).
- An optional setting, off by default, holds a message with sensitive data once when you send it, with **Send anyway**.
- Warnings when a file is attached, since files aren't checked, and when the chat box can't be found, with **Update now** when a DataFog update is waiting. If a check fails, the badge shows an error code to report to help@datafog.ai.
- A DataFog side panel, opened from a tab on the page's right edge or the toolbar icon, that follows your browser's light or dark theme.

### Security

- Detection runs on your device with [DataFog Core](https://github.com/DataFog/datafog-core) 1.6. The extension makes no network requests, and errors carry codes only, never your text.
- The vault uses FogVault through Core's adapter, with an Argon2 password key. The password and originals are never stored unencrypted or shown to the chat site's scripts.
- A remembered device uses a software key that can't be exported, so anyone who can use your Chrome profile within the 30 days can unlock the vault.
- Permissions requested: `storage` for settings, `sidePanel` for the DataFog panel, and `offscreen` to keep Core running while the panel is closed.
