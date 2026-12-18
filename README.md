# datafog browser extension

**Catch personal details before they reach an AI chat.**

datafog checks what you type into ChatGPT, Claude, Gemini, Grok, and DeepSeek for things like email addresses, card numbers, API keys, names, and mailing addresses. When it finds one, you can mask it before you send. Detection and masking run on your device.

<p align="center">
  <img src="assets/readme/mask-demo.gif" width="420" alt="Ctrl + Shift + Space opens in-chat review. M masks the email, R redacts the phone number, and Enter applies both changes without sending the draft.">
</p>

## Features

- **Checks as you type.** A small circle beside the chat box shows what it found. Pasting is checked immediately.
- **Mask what matters.** Choose **Mask**, **Redact**, or **Keep** for each occurrence in chat. Put it all back with Undo if needed.
- **Read answers with your original values.** Turn on **Show originals** in an answer to see the details you masked. The chat site only ever sees placeholders.
- **Check PDFs too.** Drop a PDF into the **Mask** tab. You’ll see the masked **Preview** first. Switch to **Original** to compare. **Copy preview** writes to the clipboard. **Insert into chat** updates your draft without sending it. Scanned pages work offline.
- **Protect additional text.** Select text or type a phrase to find all matches. In PDFs, manually added text can be redacted or kept. Mask is unavailable for those selections.
- **Your rules.** Always allow a value you don't care about, always flag one you do, and choose which kinds of details and which sites to check.

## Try the guide

On first install, watch how to mask, redact or keep details directly in a chat draft. The optional PDF demo shows how to review text before adding it to a chat. Files attached directly to chat bypass that review.

Choose the recommended checks or expand **Customize** before saving. To repeat the examples without changing settings, open **Settings → About → Replay the getting started guide**.

## Review a chat draft

Click a highlighted detail, choose **Review** in the datafog circle, or press **Ctrl + Shift + Space** in the composer. Select your own text first to protect just that occurrence. **Always flag this phrase** also saves it as a rule.

- **Mask** (`M`) replaces the detail with a placeholder such as `[[EMAIL_7KQ4ZM]]`. The original stays in your encrypted vault for restoration in answers.
- **Redact** (`R`) replaces the detail with a label such as `[EMAIL]`. The vault doesn't save the original.
- **Keep** (`Space`) leaves that occurrence as typed.
- **Tab** and **Shift + Tab** move between details without changing their choices.
- **Enter** applies only your choices to the unsent draft. Skipped details stay highlighted. **Escape** discards the preview. After applying, **Undo** restores the draft.

Open the datafog circle for bulk changes. You can turn off in-chat review shortcuts under **Settings → Behavior** and use the buttons instead. The same **Mask**, **Redact** and **Keep** choices apply to detected details in PDFs, both in the sidebar and in the larger view.

⚠️ datafog finds sensitive details automatically, so it can miss some or flag things that aren't sensitive. Treat it not as a guarantee, but as a security layer for personal details.

## Install

### Chrome Web Store

Coming soon.

### From a release

1. Download `datafog-<version>.zip` from the [latest release](https://github.com/DataFog/datafog-browser-extension/releases/latest) and unzip it into a folder.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the unzipped folder.

This copy doesn't update itself. To update, replace the folder's contents with a newer release, then choose **Reload** on datafog in `chrome://extensions`.

### From source

Requirements: Node.js 24 and Google Chrome.

```bash
git clone https://github.com/DataFog/datafog-browser-extension.git
cd datafog-browser-extension
npm ci
npm run build
```

Then load the `dist/` folder with **Load unpacked**, as in steps 2 and 3 above.

Once it's installed, open a supported chat site and try typing `my email is jane@example.com`.

Click the datafog toolbar icon and open **Vault** to see saved originals. Use the gear to manage **Rules** in settings.

To uninstall, choose **Remove** on datafog in `chrome://extensions`. This also deletes the vault.

## Privacy

datafog checks text locally. Your prompts, PDFs and saved originals stay out of usage reports. **Settings → Privacy** lets you opt in to sharing [feature and error counts](docs/usage-counts.md) with DataFog via Cloudflare. Sharing starts off. Turn it off anytime to clear pending counts. Detection is powered by [DataFog Core](https://github.com/DataFog/datafog-core). See the [privacy policy](https://datafog.ai/privacy-policy).

## Contributing and security

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started. To report a vulnerability, email help@datafog.ai or see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Built by [datafog](https://datafog.ai).
