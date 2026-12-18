# Onboarding clips

The Getting started guide uses the draft, inline editing and PDF clips. The two older reply clips remain here as references and are excluded from the build. The chat, reply, contact details and PDF are fictional. The draft and reply recordings share a temporary Chrome profile so the reply uses the same placeholder as the draft. The inline editing and PDF recordings each use a separate temporary profile.

- `replace.webm` (12 seconds) shows Ctrl + Shift + Space opening review for an email address and a phone number. Hovering over Mask compares it with Redact. M masks the email, R redacts the phone number and Enter applies both changes. The draft stays unsent and Undo appears.
- `inline.webm` (10 seconds) shows a click on a highlighted email opening the popup. M masks that email, R redacts the phone number, Space keeps the team email and Enter updates the draft without sending.
- `originals.webm` (3 seconds) shows the same email placeholder in a simulated reply. Show originals reveals the address locally.
- `copy.webm` (3 seconds) shows Copy with originals followed by a paste into an email draft. The capture checked the copy status, clipboard contents and pasted address.
- `upload.webm` (11 seconds) shows `brief.pdf` dropped on the Mask tab. Preview opens with two reversible placeholders. In Original, the user chooses Redact for one address. Preview then shows one redaction and one reversible mask. The demonstration stops at Insert into chat with the composer still empty.

Each clip is a 420 × 360, 30 fps VP9 WebM with no audio track. Its matching PNG shows the review or result for paused and reduced-motion viewing. The README GIF uses the same frames as `replace.webm` at 15 fps.

The capture used the repository’s Playwright extension fixture. The chat and email layouts, keyboard hints, dragged-file chip and pointer were styled for the recording. The controls and comparison animation come from the built extension. The recordings checked that no message was sent and that the PDF preview hid both original addresses. FFmpeg encoded timestamped screenshots. Temporary capture scripts and frames live under the ignored `.playwright/` directory.
