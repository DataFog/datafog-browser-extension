# Onboarding clips

The four silent clips show the extension in an isolated Chromium profile with a local chat fixture. The proposal, email addresses and PDF are fictional. No real account, vault or message was used.

- `replace.webm` (6 seconds) shows the badge finding one address in a draft. With Reversible mask selected, Mask 1 replaces it with a placeholder.
- `originals.webm` (3 seconds) shows the same placeholder in a simulated answer. Show originals reveals the address locally.
- `copy.webm` (3 seconds) shows Copy with originals followed by a paste into an email draft. The capture cleared the clipboard first and checked both the copy status and the pasted address.
- `upload.webm` (11 seconds) shows `brief.pdf` dropped on the Mask tab. Preview opens with two reversible placeholders. In Original, the user chooses Mask for one address. Preview then shows one mask and one reversible placeholder. The demonstration stops at Insert into chat with the composer still empty.

Each clip is a 420 × 360, 30 fps VP9 WebM with no audio track. Its matching PNG shows the review or result for paused and reduced-motion viewing.

The capture used the repository's Playwright extension fixture and a fresh temporary profile for each scenario. Only the fictional chat and email page, dragged-file chip and pointer were styled for presentation. The controls are from the built extension. The recordings checked that no message was sent and that the PDF preview hid both original addresses. FFmpeg encoded timestamped screenshots. Temporary capture scripts and frames live under the ignored `.playwright/` directory.
