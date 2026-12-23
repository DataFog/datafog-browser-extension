# datafog browser extension

**Mask sensitive details in prompts and PDFs before you send them to an AI chat.** DataFog runs locally in Chrome and works with ChatGPT, Claude, Gemini, Grok, and DeepSeek.

[**Add to Chrome**](https://chromewebstore.google.com/detail/datafog/akphlokfbhdginhphckjjngihgjlbfcm) · [Latest release](https://github.com/DataFog/datafog-browser-extension/releases/latest) · [Build from source](#build-from-source) · [MIT license](LICENSE)

<p align="center">
  <a href="assets/readme/statement-demo.mp4?raw=true">
    <img src="assets/readme/statement-demo.webp" width="800" alt="DataFog masks the cardholder’s name, address, phone and account number in a sample PDF. The reviewed text goes into ChatGPT with all 40 purchases intact.">
  </a>
</p>

[Download the 15-second demo (MP4)](assets/readme/statement-demo.mp4?raw=true) · [Download the fictional statement (PDF)](assets/readme/sample-statement.pdf?raw=true)

## Try the guide

On first install, watch how to mask, redact or keep details directly in a chat draft. The optional PDF demo shows how to review text before adding it to a chat. Files attached directly to chat bypass that review.

Choose the recommended checks or expand **Customize** before saving. To repeat the examples without changing settings, open **Settings → About → Replay the getting started guide**.

## Try it with a sample statement

Suppose you want to ask “Where did my money go last month?” The merchant names and amounts help answer that question. Your account number doesn’t.

1. Install DataFog and open a supported chat site. Click the extension icon and open **Mask** in the sidebar.
2. Drop the [sample PDF](assets/readme/sample-statement.pdf?raw=true) into the sidebar. Compare **Preview** with **Original**. Mask the name, address, phone number, and account number. Check the payment slip too.
3. Check page 3 for **40 purchases totaling $2,443.68**. Choose **Insert into chat** to inspect the reviewed text in your draft. You can stop here without sending a message.

**Where you start matters.** The sidebar processes the PDF locally and inserts only the reviewed text. It leaves the original file unchanged. If you attach that file directly to the chat, the site receives the original.

## How it works

```mermaid
flowchart TD
  PDF[PDF in the sidebar] --> Extract[Local text extraction and OCR]
  Extract --> Scan[DataFog Core in WebAssembly]
  Draft[Text in the chat box] --> Scan
  Scan --> Review[Review each finding]
  Review -->|Mask| Vault[Encrypted local vault]
  Review -->|Apply or insert| Chat[Reviewed chat draft]
  Vault -->|Restore known placeholders| Local[Local view of the reply]
```

The [content script](src/content.ts) reads the chat box after you pause typing or paste. For PDFs, a [worker](src/pdf-runtime.ts) uses LiteParse and bundled OCR models to read text and scanned pages. [DataFog Core](https://github.com/DataFog/datafog-core), written in Rust and compiled to WebAssembly, checks the text on your device.

## Review a chat draft

Click a highlighted detail, choose **Review** in the datafog circle, or press **Ctrl + Shift + Space** in the composer. Select your own text first to protect just that occurrence. **Always flag this phrase** also saves it as a rule.

- **Mask** (`M`) replaces the detail with a placeholder such as `[[EMAIL_7KQ4ZM]]`. The original stays in your encrypted vault for restoration in answers.
- **Redact** (`R`) replaces the detail with a label such as `[EMAIL]`. The vault doesn't save the original.
- **Keep** (`Space`) leaves that occurrence as typed.
- **Tab** and **Shift + Tab** move between details without changing their choices.
- **Enter** applies only your choices to the unsent draft. Skipped details stay highlighted. **Escape** discards the preview. After applying, **Undo** restores the draft.

Open the datafog circle for bulk changes. You can turn off in-chat review shortcuts under **Settings → Behavior** and use the buttons instead. The same **Mask**, **Redact** and **Keep** choices apply to detected details in PDFs, both in the sidebar and in the larger view.

<p align="center">
  <img src="assets/readme/mask-demo.gif" width="420" alt="Ctrl + Shift + Space opens in-chat review. M masks the email, R redacts the phone number, and Enter applies both changes without sending the draft.">
</p>

Use **Undo** before you edit the draft again. If a reply includes a known placeholder, **Show originals** restores the value in your local view. **Copy with originals** puts the restored text on your clipboard. The provider’s copy of the reply still contains the placeholder.

## Privacy and permissions

- **Chat sites can read their own input fields.** Text you type or paste directly into a chat box is available to that page before DataFog masks it. Local detection cannot prevent a site from reading an unsent draft.
- **DataFog does not receive your prompts, PDFs, or saved originals.** Sharing [feature and error counts](docs/usage-counts.md) via Cloudflare is off by default. You can opt in under **Settings → Privacy**.
- **Your Chrome profile unlocks the vault.** [FogVault](src/vault.ts) encrypts saved originals locally. The [key](src/device.ts) is available to the extension automatically, so someone with access to your profile may be able to view them. Use **Forget** to remove a saved original. Uninstalling the extension deletes the vault and prevents recovery of those values from old placeholders.

The [manifest](manifest.json) limits host access to the five supported chat sites. DataFog uses `scripting` to activate in already-open tabs and `contextMenus` for **Mask selection with datafog**. The sidebar and local processing use `sidePanel` and `offscreen`. The extension uses `storage` for local state and `alarms` to expire activity data and schedule optional reports.

[Privacy policy](https://datafog.ai/browser-extension/privacy-policy) · [Permission details](docs/chrome-web-store-permissions.md)

## Detection and limits

- [Rules](src/detect.ts) check for patterns such as email addresses, phone numbers, card numbers, labeled account numbers, and API keys. A [local model](src/model.ts) checks names and mailing addresses. Dates, ZIP codes, IP addresses, and UUIDs are [off by default](src/settings.ts). Use **Settings** to choose types and sites, or **Rules** to always flag or allow a specific value.
- Detection can miss details or flag harmless text. Review warnings and check the preview. Right-click text in a chat and choose **Mask selection with datafog**, or select missed text in a PDF. Manually added PDF text can be redacted or kept.
- PDFs are limited to 50 MB and 100 pages. OCR can misread numbers or skip text. Compare the preview with the original, especially for scans and tables.
- Masking identifiers can still leave revealing context, including dates, merchants, and amounts. Review what you keep before sending.

## Install without the Chrome Web Store

### From a release

Download `datafog-<version>.zip` from the [latest release](https://github.com/DataFog/datafog-browser-extension/releases/latest) and unzip it. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the unzipped folder. To update, replace the folder contents with a newer release and click **Reload**.

### Build from source

Use Node.js 24 and Google Chrome.

```bash
git clone https://github.com/DataFog/datafog-browser-extension.git
cd datafog-browser-extension
npm ci
npm run build
```

Load `dist/` as an unpacked extension using the steps above. To uninstall either build, choose **Remove** in `chrome://extensions`.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for the code map and tests. Report vulnerabilities privately to help@datafog.ai as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Built by [datafog](https://datafog.ai).
