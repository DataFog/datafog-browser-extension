import { expect, loseDeviceKeys, test } from "./fixtures";
import { hasPdf112, pdf112 } from "../scripts/pdf-fixtures.mjs";

const emails = ["first@example.org", "second@example.org", "third@example.org"];

// A single native-text page with known offsets and three independent decisions.
function emailPdf() {
  return pagedPdf([emails], "choices.pdf");
}

// Native-text pages, one line per value.
function pagedPdf(pages: string[][], name: string) {
  const count = pages.length;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${pages
      .map((_, i) => `${4 + i * 2} 0 R`)
      .join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((lines, i) => {
      const stream =
        "BT /F1 16 Tf 40 740 Td 24 TL " +
        lines.map((line) => "(" + line + ") Tj T*").join(" ") +
        " ET";
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        "<< /Length " +
          stream.length +
          " >>\nstream\n" +
          stream +
          "\nendstream",
      ];
    }),
  ];
  let source = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(source.length);
    source += i + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  const start = source.length;
  source +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((x) => String(x).padStart(10, "0") + " 00000 n \n")
      .join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n` +
    start +
    "\n%%EOF\n";
  return { name, mimeType: "application/pdf", buffer: Buffer.from(source) };
}

test("a statement masks the whole city line in preview and the draft", async ({
  extension,
  chat,
}) => {
  const panel = await extension.panel();
  // The surrounding transactions are significant. The model detects Boston
  // on the address alone, but misses it in this statement.
  const transactions = Array.from(
    { length: 8 },
    (_, i) => `Nov 0${i + 1} Nov 0${i + 2} BK-480${i} Coffee Shop $13.58`,
  );
  const statement = pagedPdf(
    [
      [
        "BANK BUSINESS ESSENTIALS CREDIT CARD",
        "CARDHOLDER",
        "Emily Carter",
        "10 Myrtle St",
        "Boston, MA 02114",
        ...transactions,
      ],
    ],
    "statement.pdf",
  );
  await panel.locator("#pdf-file").setInputFiles(statement);
  await expect(panel.locator("#pdf-insert")).toBeEnabled({ timeout: 20000 });
  await panel.locator("#pdf-original").click();
  const preview = panel.locator("#pdf-preview");
  await expect(preview).toContainText("Boston, MA 02114");
  await panel.locator('#pdf-all [data-mode="redact"]').click();
  await panel.locator("#pdf-as-sent").click();
  await expect(preview).toContainText("[ADDRESS]");
  await expect(preview).not.toContainText("Boston");
  await panel.locator("#pdf-insert").click();
  const draft = chat.locator("#prompt-textarea");
  await expect(draft).toContainText(transactions.join("\n"));
  await expect(draft).not.toContainText(/Myrtle|Boston|02114/);
});

test("approved PDF text enters the provider only on insertion and leaves only on send", async ({
  extension,
  chat,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("Existing draft.");
  const panel = await extension.panel();
  await expect(panel.locator("#pdf-file")).toBeEnabled();
  await expect(panel.locator("#pdf-tools input[type=checkbox]")).toHaveCount(0);
  const requests: string[] = [];
  await chat.route("**/fixture-send", async (route) => {
    requests.push(route.request().postData() ?? "");
    await route.fulfill({ status: 200, body: "OK" });
  });
  const observed = await chat.evaluateHandle(() => {
    const values: string[] = [];
    const pageEditor = document.querySelector<HTMLElement>("#prompt-textarea")!;
    const capture = () => values.push(pageEditor.innerText);
    new MutationObserver((records) => {
      capture();
      for (const record of records) {
        if (record.oldValue) values.push(record.oldValue);
        for (const node of record.removedNodes)
          values.push(node.textContent ?? "");
      }
    }).observe(pageEditor, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
    });
    pageEditor.addEventListener("input", capture);
    document.querySelector("form")!.addEventListener("submit", () => {
      void fetch("/fixture-send", {
        method: "POST",
        body: pageEditor.innerText,
      });
    });
    return values;
  });
  await panel.locator('input[type="file"]').setInputFiles(emailPdf());
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  await expect(panel.locator("#pdf-preview .pdf-inline-value")).toHaveCount(3);
  const marks = panel.locator("#pdf-preview .pdf-inline-value");
  await marks.nth(1).click();
  await expect(
    panel
      .locator("#pdf-preview")
      .getByRole("button", { name: "Mask", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await panel
    .locator("#pdf-preview")
    .getByRole("button", { name: "Redact", exact: true })
    .click();
  await expect(marks.nth(1)).toHaveClass(/redact/);
  await marks.nth(2).click();
  await panel
    .locator("#pdf-preview")
    .getByRole("button", { name: "Keep", exact: true })
    .click();
  await expect(marks.nth(2)).toHaveClass(/keep/);
  await panel.locator("#pdf-as-sent").click();
  await expect(marks.first()).toHaveText(/^\[\[EMAIL_[A-Z0-9]+\]\]$/);
  const exactToken = await marks.first().innerText();
  await expect(editor).toHaveText("Existing draft.");
  expect(requests).toEqual([]);
  await panel.locator("#pdf-insert").click();
  await expect(editor).toContainText(emails[2]);
  const approved = await editor.innerText();
  expect(approved).toContain(exactToken);
  expect(approved).toMatch(
    /Existing draft\.[\s\S]*\[\[EMAIL_[A-Z0-9]+\]\][\s\S]*\[EMAIL\]/,
  );
  const captured = await observed.jsonValue();
  for (const email of emails.slice(0, 2))
    expect(captured.join("\n")).not.toContain(email);
  expect(
    await chat
      .locator('input[type="file"]')
      .evaluate((input: HTMLInputElement) => input.files?.length),
  ).toBe(0);
  expect(requests).toEqual([]);
  await chat.locator('[data-testid="send-button"]').click();
  await expect.poll(() => requests).toEqual([approved]);
  await extension.restart();
  await extension.newChat();
  const reopened = await extension.panel();
  await reopened.locator('[data-view="vault"]').click();
  await expect(reopened.locator("#originals")).toContainText(emails[0]);
  await expect(reopened.locator("#originals")).not.toContainText(emails[1]);
  await expect(reopened.locator("#originals")).not.toContainText(emails[2]);
});

test("changing the chat draft during PDF review preserves the edit", async ({
  extension,
  chat,
}) => {
  const panel = await extension.panel();
  await panel.locator('input[type="file"]').setInputFiles(emailPdf());
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("My newer draft");
  await panel.locator("#pdf-insert").click();
  await expect(panel.locator("#pdf-status")).toContainText(
    /changed|scan again/i,
  );
  await expect(editor).toHaveText("My newer draft");
});

test("switching conversations in the tab prevents PDF insertion", async ({
  extension,
  chat,
}) => {
  const panel = await extension.panel();
  await panel.locator('input[type="file"]').setInputFiles(emailPdf());
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  // Each tab has its own panel, which stays open as the tab moves to
  // another conversation
  await chat.goto("https://chatgpt.com/c/other");
  await chat.locator("datafog-badge").waitFor({ state: "attached" });
  await panel.locator("#pdf-insert").click();
  await expect(panel.locator("#pdf-status")).toContainText(
    /changed|scan again|original/i,
  );
  await expect(chat.locator("#prompt-textarea")).toBeEmpty();
});

test("another tab doesn't share a tab's panel or its PDF", async ({
  extension,
  chat,
}) => {
  const panel = await extension.panel();
  await panel.locator('input[type="file"]').setInputFiles(emailPdf());
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  const other = await extension.newChat({ path: "/c/other" });
  const otherPanel = await extension.panel(undefined, other);
  await expect(otherPanel.locator("#pdf-insert")).toBeDisabled();
  await expect(chat.locator("#prompt-textarea")).toBeEmpty();
  await expect(other.locator("#prompt-textarea")).toBeEmpty();
});

test("a rejected PDF vault commit leaves all originals out of the draft", async ({
  extension,
  chat,
}) => {
  const panel = await extension.panel();
  await panel.locator('input[type="file"]').setInputFiles(emailPdf());
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  // Inject a commit failure at the panel's messaging boundary.
  await panel.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    Object.defineProperty(chrome.runtime, "sendMessage", {
      value: (message: { type: string }) =>
        message.type === "pdf-apply"
          ? Promise.resolve({ error: "vault_write_failed" })
          : original(message),
    });
  });
  await panel.locator("#pdf-insert").click();
  await expect(panel.locator("#pdf-status")).toContainText(
    /fail|save|insert|error/i,
  );
  await expect(chat.locator("#prompt-textarea")).toBeEmpty();
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

for (const detector of ["cnn", "rampart"])
  test(`mixed PDF review and insertion with ${detector} run offline with one copy of each text layer`, async ({
    extension,
    chat,
  }) => {
    const options = await extension.options();
    await expect(options.locator("#detector")).toHaveValue("rampart");
    if (detector === "cnn") {
      await options.locator("#detector").selectOption(detector);
      await expect(options.locator("#status")).toHaveText("Saved");
    }
    await options.close();
    const panel = await extension.panel();
    await extension.context.setOffline(true);
    await panel
      .locator("#pdf-file")
      .setInputFiles("e2e/pdf-fixtures/mixed.pdf");
    await expect(panel.locator("#pdf-insert")).toBeEnabled({ timeout: 30000 });
    await panel.locator("#pdf-original").click();
    const extracted = (await panel.locator("#pdf-preview").textContent()) ?? "";
    for (const value of ["jane@example.com", "123 Main Street", "Unit 4"]) {
      expect(extracted.toLowerCase().split(value.toLowerCase())).toHaveLength(
        2,
      );
    }
    const findings = await panel
      .locator("#pdf-preview .pdf-inline-value")
      .allTextContents();
    await panel.locator("#pdf-insert").click();
    await expect(panel.locator("#pdf-inserted")).toBeVisible();
    const approved = await chat.locator("#prompt-textarea").innerText();
    expect(approved).not.toContain("jane@example.com");
    await expect(chat.locator("#sent-count")).toHaveText("0");
    if (process.env.PDF_EVAL)
      console.log(JSON.stringify({ detector, extracted, findings, approved }));
  });

test("dropping a PDF and undoing insertion restores the original chat draft", async ({
  extension,
  chat,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("Draft introduction");
  const panel = await extension.panel();
  const transfer = await panel.evaluateHandle(
    ({ bytes, name }) => {
      const data = new DataTransfer();
      data.items.add(
        new File([Uint8Array.from(bytes)], name, { type: "application/pdf" }),
      );
      return data;
    },
    { bytes: [...emailPdf().buffer], name: "dropped.pdf" },
  );
  await panel
    .locator("#pdf-drop")
    .dispatchEvent("drop", { dataTransfer: transfer });
  await expect(panel.locator("#pdf-file-name")).toHaveText("dropped.pdf");
  await panel.locator("#pdf-as-sent").click();
  await expect(panel.locator("#pdf-preview")).toContainText("[[EMAIL_");
  await panel.locator("#pdf-insert").click();
  const badge = extension.badge(chat);
  await expect
    .poll(async () => (await badge.state(".paste-toast")).text)
    .toContain("Inserted");
  await badge.click(".toast-undo");
  await expect(editor).toHaveText("Draft introduction");
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("a page that can't be checked is flagged, held when sends are held, and goes in as written", async ({
  extension,
  chat,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.close();
  await chat.bringToFront();
  const panel = await extension.panel();
  // Inject a scan failure for the second page at the panel's messaging
  // boundary, as an unexpected error would
  await panel.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    Object.defineProperty(chrome.runtime, "sendMessage", {
      value: (message: { type: string; text?: string }) =>
        message.type === "pdf-scan" && message.text?.includes("second@")
          ? Promise.resolve({ error: "model_failed" })
          : original(message),
    });
  });
  await panel
    .locator('input[type="file"]')
    .setInputFiles(
      pagedPdf([["first@example.org"], ["second@example.org"]], "two.pdf"),
    );

  await expect(panel.locator("#pdf-hold")).toBeVisible();
  await expect(panel.locator("#pdf-status")).toContainText(
    "1 page has text that couldn't be checked",
  );
  await expect(panel.locator("#pdf-insert")).toBeDisabled();
  await panel.locator("#pdf-page").selectOption("1");
  await expect(panel.locator("#pdf-page-warning")).toContainText(
    "Part of this page couldn't be checked",
  );
  await panel.locator("#pdf-insert-anyway").click();

  const editor = chat.locator("#prompt-textarea");
  await expect(editor).toContainText("second@example.org");
  await expect(editor).not.toContainText("first@example.org");
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("All pages controls change every value in the PDF from the sidebar or the larger view", async ({
  extension,
  chat,
}, testInfo) => {
  const panel = await extension.panel();
  await panel
    .locator("#pdf-file")
    .setInputFiles(
      pagedPdf([["first@example.org"], ["second@example.org"]], "two.pdf"),
    );
  await expect(panel.locator("#pdf-insert")).toBeEnabled({ timeout: 30000 });
  await expect(panel.locator("#pdf-all")).toBeVisible();
  const popupReady = panel.context().waitForEvent("page");
  await panel.locator("#pdf-larger").click();
  const popup = await popupReady;
  await expect(popup.locator("#all-controls")).toBeVisible();
  // Leaving every value out from the larger view reaches the sidebar
  await popup.locator('#all-controls [data-mode="keep"]').click();
  await expect(panel.locator('#pdf-all [data-mode="keep"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await popup.locator('#all-controls [data-mode="replace"]').click();
  await expect(
    popup.locator('#all-controls [data-mode="replace"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(popup.locator("#insert")).toBeEnabled();
  await popup.screenshot({ path: testInfo.outputPath("larger-view-all.png") });
  const closed = popup.waitForEvent("close");
  await popup
    .locator("#back")
    .click()
    .catch(() => {});
  await closed;
  await panel.locator('#pdf-all [data-mode="redact"]').click();
  await expect(panel.locator('#pdf-all [data-mode="redact"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  await panel.screenshot({ path: testInfo.outputPath("sidebar-all.png") });
  await panel.locator("#pdf-insert").click();
  const composer = chat.locator("#prompt-textarea");
  await expect(composer).toContainText("[EMAIL]");
  await expect(composer).not.toContainText("first@example.org");
  await expect(composer).not.toContainText("second@example.org");
});

test("says up front when names and addresses weren't checked in a PDF", async ({
  extension,
}, testInfo) => {
  const panel = await extension.panel();
  // Report the model down at the panel's messaging boundary
  await panel.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    Object.defineProperty(chrome.runtime, "sendMessage", {
      value: async (message: { type: string }) => {
        const response = await original(message);
        return message.type === "pdf-scan" && !("error" in response)
          ? { ...response, modelUnavailable: true }
          : response;
      },
    });
  });
  await panel
    .locator('input[type="file"]')
    .setInputFiles(pagedPdf([["first@example.org"]], "one.pdf"));
  await expect(panel.locator("#pdf-model-down")).toBeVisible();
  await expect(panel.locator("#pdf-model-down")).toContainText(
    "Names and addresses aren't being checked",
  );
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  await panel.screenshot({ path: testInfo.outputPath("pdf-model-down.png") });
});

test("without the vault, PDF review warns up front and inserts only redacted values", async ({
  extension,
  chat,
}, testInfo) => {
  // A check opens the vault, so there are keys to lose
  await chat.locator("#prompt-textarea").fill("first@example.org");
  const badge = extension.badge(chat);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await loseDeviceKeys(extension.worker);
  await extension.restart();
  const restarted = await extension.newChat();
  const panel = await extension.panel(undefined, restarted);
  await panel
    .locator("#pdf-file")
    .setInputFiles(
      pagedPdf([["first@example.org"], ["second@example.org"]], "two.pdf"),
    );
  await expect(panel.locator("#pdf-insert")).toBeEnabled({ timeout: 30000 });
  await expect(panel.locator("#pdf-vault-down")).toContainText(
    "The vault can't be opened right now",
  );
  const reversible = panel.locator('#pdf-all [data-mode="replace"]');
  await expect(reversible).toBeDisabled();
  await expect(reversible).toHaveAttribute(
    "title",
    "Unavailable because the vault can't be opened right now",
  );
  await expect(panel.locator('#pdf-all [data-mode="redact"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panel.screenshot({ path: testInfo.outputPath("pdf-vault-down.png") });
  await panel.locator("#pdf-insert").click();
  await expect(panel.locator("#pdf-inserted")).toBeVisible();
  await expect(panel.locator("#pdf-vault")).toBeHidden();
  const composer = restarted.locator("#prompt-textarea");
  await expect(composer).toContainText("[EMAIL]");
  await expect(composer).not.toContainText("@example.org");
});

for (const fallback of [false, true])
  test("manual one occurrence " + fallback, async ({ extension, chat }) => {
    let target = chat;
    if (fallback) {
      await chat.locator("#prompt-textarea").fill("first@example.org");
      await expect
        .poll(async () => (await extension.badge(chat).state(".dot")).text)
        .toBe("1");
      await loseDeviceKeys(extension.worker);
      await extension.restart();
      target = await extension.newChat();
    }
    const panel = await extension.panel(undefined, target);
    const phrase = "orchid delta";
    await panel
      .locator("#pdf-file")
      .setInputFiles(
        pagedPdf([[phrase + " and " + phrase], [phrase]], "repeat.pdf"),
      );
    await expect(panel.locator("#pdf-insert")).toBeEnabled();
    const view = panel.locator("#pdf-preview");
    await expect(view.locator(".pdf-inline-value")).toHaveCount(0);
    const rect = await view.evaluate((el, value) => {
      const node = el.firstChild!;
      const range = document.createRange();
      const start = node.textContent!.lastIndexOf(value);
      range.setStart(node, start);
      range.setEnd(node, start + value.length);
      return range.getBoundingClientRect().toJSON();
    }, phrase);
    await panel.mouse.move(rect.right - 1, rect.y + 5);
    await panel.mouse.down();
    await panel.mouse.move(rect.left + 1, rect.y + 5, { steps: 12 });
    await panel.mouse.up();
    await panel.screenshot({ path: "output/selection-" + fallback + ".png" });
    const bar = panel.locator(".manual-bar");
    const redact = bar.getByRole("button", { name: "Redact", exact: true });
    await expect(redact).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Mask", exact: true }),
    ).toHaveCount(0);
    await redact.click({ timeout: 3000 });
    await panel.locator("#pdf-as-sent").click();
    await expect(view).toHaveText("orchid delta and [CUSTOM]");
    await panel.locator("#pdf-insert").click();
    await expect(target.locator("#prompt-textarea")).toHaveText(
      "orchid delta and [CUSTOM] orchid delta",
    );
  });

test("manual expansion across a reversible highlight in the larger viewer", async ({
  extension,
  chat,
}) => {
  const options = await extension.options();
  await options.locator("#detector").selectOption("cnn");
  await expect
    .poll(() =>
      options.evaluate(
        async () =>
          (await chrome.runtime.sendMessage({ type: "settings-get" })).detector,
      ),
    )
    .toBe("cnn");
  await options.close();
  const panel = await extension.panel();
  await panel
    .locator("#pdf-file")
    .setInputFiles(
      pagedPdf([["ref first@example.org", "second@example.org"]], "expand.pdf"),
    );
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  const ready = panel.context().waitForEvent("page");
  await panel.locator("#pdf-larger").click();
  const popup = await ready;
  const view = popup.locator("#document-text");
  await expect(view.locator(".pdf-inline-value")).toHaveCount(2);
  await popup.locator("#original").click();
  await expect(view).toContainText("first@example.org");
  const coords = await view.evaluate((el) => {
    const r = document.createRange();
    r.setStart(el.firstChild!, 0);
    r.setEnd(el.querySelector("button")!.firstChild!, 17);
    const box = r.getBoundingClientRect();
    return { x: box.left + 1, y: box.top + 6, end: box.right - 3 };
  });
  await popup.mouse.move(coords.x, coords.y);
  await popup.mouse.down();
  await popup.mouse.move(coords.end, coords.y, { steps: 15 });
  await popup.mouse.up();
  await expect(popup.locator(".manual-bar .primary")).toHaveText("Redact");
  await expect(
    popup
      .locator(".manual-bar")
      .getByRole("button", { name: "Mask", exact: true }),
  ).toHaveCount(0);
  await popup.locator(".manual-bar .primary").click();
  await expect(panel.locator(".manual")).toHaveText("ref first@example.org");
  await popup
    .locator("#finding-list tr")
    .filter({ hasText: "Added by you" })
    .getByText("Keep", { exact: true })
    .click();
  await expect(view.locator(".manual.keep")).toHaveCount(1);
  await popup.locator("#pdf-add").getByText("Undo").click();
  await expect(view.locator(".manual.redact")).toHaveCount(1);
  await panel.locator("#pdf-as-sent").click();
  await expect(view).toContainText("[CUSTOM]");
  await expect(view).toContainText("[[EMAIL_");
  const expected = await view.textContent();
  await panel.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value;
        },
      },
    }),
  );
  await panel.locator("#pdf-copy").click();
  await expect(panel.locator("body")).toHaveAttribute("data-copied", expected!);
  await panel.locator("#pdf-insert").click();
  await expect(chat.locator("#prompt-textarea")).toHaveText(expected!);
});

test("manual merchant redaction and undo preserve the statement", async ({
  extension,
  chat,
}) => {
  test.skip(
    !hasPdf112 && !process.env.CI,
    "Clone DataFog/datafog-test-fixtures next to this repo, or set DATAFOG_FIXTURES",
  );
  await chat.bringToFront();
  const panel = await extension.panel();
  await panel.locator("#pdf-file").setInputFiles(`${pdf112}/issue-112.pdf`);
  const ready = panel.locator("#pdf-insert");
  await expect(ready).toBeEnabled({ timeout: 30000 });
  await panel.locator('#pdf-all [data-mode="redact"]').click();
  await expect(ready).toBeEnabled();
  const view = panel.locator("#pdf-preview");
  const merchant = "Netflix Monthly";
  for (const value of await panel
    .locator("#pdf-page option")
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("value")!))) {
    await panel.locator("#pdf-page").selectOption(value);
    if ((await view.textContent())?.includes(merchant)) break;
  }
  await panel.locator("#pdf-as-sent").click();
  const baseline = await view.textContent();
  await panel.locator("#pdf-original").click();
  await view.evaluate((el, phrase) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const start = node.textContent!.indexOf(phrase);
      if (start >= 0) {
        el.scrollIntoView({ block: "center" });
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + phrase.length);
        el.scrollTop +=
          range.getBoundingClientRect().top -
          el.getBoundingClientRect().top -
          el.clientHeight / 2;
        window
          .getSelection()!
          .setBaseAndExtent(node, start, node, start + phrase.length);
        return;
      }
    }
    throw new Error("Merchant missing");
  }, merchant);
  await panel.locator(".manual-bar .primary").click();
  await expect(ready).toBeEnabled();
  await panel.locator("#pdf-as-sent").click();
  expect(await view.textContent()).toBe(
    baseline!.replace(merchant, "[CUSTOM]"),
  );
  await panel.locator("#pdf-add").getByText("Undo").click();
  await expect(ready).toBeEnabled();
  expect(await view.textContent()).toBe(baseline);
});

test("a long PDF has one scrollbar and keeps Insert into chat in view", async ({
  extension,
}, testInfo) => {
  const panel = await extension.panel();
  const lines = Array.from(
    { length: 28 },
    (_, i) => `Line ${i + 1} of a brief that wraps in a narrow side panel`,
  );
  await panel
    .locator("#pdf-file")
    .setInputFiles(pagedPdf([["first@example.org", ...lines]], "long.pdf"));
  const insert = panel.locator("#pdf-insert");
  await expect(insert).toBeEnabled();
  for (const [height, scroller] of [
    [800, "preview"],
    [600, "preview"],
    [420, "page"],
  ] as const) {
    await panel.setViewportSize({ width: 360, height });
    await expect
      .poll(() =>
        panel.evaluate(() => {
          const page = document.documentElement;
          const preview = document.querySelector("#pdf-preview")!;
          return [
            page.scrollHeight > page.clientHeight && "page",
            preview.scrollHeight > preview.clientHeight && "preview",
          ].filter(Boolean);
        }),
      )
      .toEqual([scroller]);
    await expect(insert).toBeInViewport({ ratio: 1 });
    await panel.screenshot({ path: testInfo.outputPath(`long-${height}.png`) });
  }
});

test("next and previous page buttons open each page at its top", async ({
  extension,
}) => {
  const panel = await extension.panel();
  await panel.setViewportSize({ width: 360, height: 600 });
  const pages = ["first", "second"].map((name) => [
    `${name}@example.org`,
    ...Array.from({ length: 27 }, (_, i) => `Line ${i + 1} of ${name}`),
  ]);
  await panel.locator("#pdf-file").setInputFiles(pagedPdf(pages, "two.pdf"));
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  const previous = panel.getByRole("button", { name: "Previous page" });
  const next = panel.getByRole("button", { name: "Next page" });
  const preview = panel.locator("#pdf-preview");
  await expect(previous).toBeDisabled();
  await preview.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await next.click();
  await expect(panel.locator("#pdf-page")).toHaveValue("1");
  await expect(preview).toContainText("Line 1 of second");
  expect(await preview.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(preview).toContainText("Line 1 of first");
});

test("typed PDF phrases cover all pages and share Keep and Undo with selections", async ({
  extension,
  chat,
}, testInfo) => {
  const settings = await extension.options();
  await settings.locator('input[value="PERSON"]').uncheck();
  await expect(settings.locator("#status")).toHaveText("Saved");
  await settings.close();
  const panel = await extension.panel();
  await panel.screenshot({ path: testInfo.outputPath("mask-start.png") });
  await panel.locator('[data-view="vault"]').click();
  await expect(panel.locator("#lookup")).toBeHidden();
  await panel.screenshot({ path: testInfo.outputPath("vault-empty.png") });
  await panel.locator("#mask-file").click();
  await panel
    .locator("#pdf-file")
    .setInputFiles(
      pagedPdf(
        [["first@example.org orchid delta"], ["orchid, orchids"]],
        "phrases.pdf",
      ),
    );
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  const view = panel.locator("#pdf-preview");
  await expect(view).toContainText("[[EMAIL_");
  await view.evaluate((el) => {
    const node = el.lastChild!;
    const offset = node.textContent!.indexOf("delta");
    window.getSelection()!.setBaseAndExtent(node, offset + 1, node, offset + 4);
  });
  await panel.locator(".manual-bar .primary").click();
  await expect(view).toContainText("orchid [CUSTOM]");
  const open = panel.context().waitForEvent("page");
  await panel.locator("#pdf-larger").click();
  const popup = await open;
  const field = popup.getByPlaceholder("Add text to redact");
  await field.fill("orchid");
  await expect(popup.locator(".maskadd span")).toHaveText("2 matches");
  await field.press("Enter");
  await expect(view.locator(".manual")).toHaveCount(2);
  await expect(popup.locator("#finding-count")).toHaveText(
    "1 detail found, 2 added by you",
  );
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  await panel.locator('#pdf-all [data-mode="keep"]').click();
  await expect(view).toHaveText("first@example.org orchid delta");
  await panel.locator("#pdf-add").getByText("Undo").click();
  await expect(view).toContainText("[CUSTOM] [CUSTOM]");
  await panel.locator("#pdf-page").selectOption("1");
  await expect(view).toHaveText("[CUSTOM], orchids");
  await panel.locator("#pdf-insert").click();
  await expect(chat.locator("#prompt-textarea")).toContainText(
    "[CUSTOM] [CUSTOM] [CUSTOM], orchids",
  );
  await expect(panel.locator("#pdf-saved")).toHaveText(
    "1 original saved to Vault",
  );
  await panel.locator("#pdf-vault").click();
  await expect(panel.locator("#originals")).toContainText("first@example.org");
});

test("Redact all covers every page from one selection", async ({
  extension,
  chat,
}, testInfo) => {
  const panel = await extension.panel();
  await panel.setViewportSize({ width: 360, height: 600 });
  await panel
    .locator("#pdf-file")
    .setInputFiles(
      pagedPdf(
        [["orchid delta and orchid delta"], ["orchid delta"]],
        "all.pdf",
      ),
    );
  const ready = panel.locator("#pdf-insert");
  await expect(ready).toBeEnabled();
  const view = panel.locator("#pdf-preview");
  await view.evaluate((el) => {
    const node = el.firstChild!;
    window.getSelection()!.setBaseAndExtent(node, 0, node, 12);
  });
  const all = panel.getByRole("button", { name: "Redact all 3", exact: true });
  await expect(all).toBeInViewport({ ratio: 1 });
  const close = panel
    .locator(".manual-bar")
    .getByRole("button", { name: "Cancel" });
  await expect(close).toBeInViewport({ ratio: 1 });
  await panel.screenshot({ path: testInfo.outputPath("redact-all.png") });
  // Hovering keeps the dark fill behind the light label
  const redact = panel.locator(".manual-bar .primary");
  const fill = await redact.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await redact.hover();
  await expect(redact).toHaveCSS("opacity", "0.88");
  await expect(redact).toHaveCSS("background-color", fill);
  await panel.screenshot({ path: testInfo.outputPath("redact-hover.png") });
  await all.click();
  await expect(view).toHaveText("[CUSTOM] and [CUSTOM]");
  await expect(ready).toBeEnabled();
  await ready.click();
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    "[CUSTOM] and [CUSTOM] [CUSTOM]",
  );
});

test("a rule added during a review applies with Scan again and keeps choices", async ({
  extension,
  chat,
}, testInfo) => {
  const panel = await extension.panel();
  await panel.setViewportSize({ width: 360, height: 600 });
  await panel
    .locator("#pdf-file")
    .setInputFiles(
      pagedPdf(
        [["first@example.org"], ["Ship project atlas and orchid delta"]],
        "rules.pdf",
      ),
    );
  const insert = panel.locator("#pdf-insert");
  await expect(insert).toBeEnabled();
  const view = panel.locator("#pdf-preview");
  await panel.locator('#pdf-preview [data-finding-id^="0:"]').click();
  await view.locator('[data-mode="redact"]').click();
  await expect(insert).toBeEnabled();
  await panel.locator("#pdf-page").selectOption("1");
  const field = panel.getByPlaceholder("Add text to redact");
  await field.fill("orchid delta");
  await field.press("Enter");
  await expect(view).toHaveText("Ship project atlas and [CUSTOM]");
  await expect(insert).toBeEnabled();

  const options = await extension.options();
  await options.locator("#denylist-value").fill("Project Atlas");
  await options.locator("#denylist-add button").click();
  await expect(options.locator("#denylist li")).toContainText("Project Atlas");
  await options.close();
  await chat.bringToFront();
  const notice = panel.locator("#pdf-rescan");
  await expect(notice).toContainText("Your settings changed");
  await expect(insert).toBeDisabled();
  await expect(insert).toBeInViewport({ ratio: 1 });
  await panel.screenshot({ path: testInfo.outputPath("rescan.png") });

  await notice.getByRole("button", { name: "Scan again" }).click();
  await expect(insert).toBeEnabled();
  await expect(notice).toBeHidden();
  await expect(panel.locator("#pdf-page")).toHaveValue("1");
  await expect(view).toHaveText(/^Ship \[\[DENYLIST_\w+\]\] and \[CUSTOM\]$/);
  await insert.click();
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    /^\[EMAIL\]\s*Ship \[\[DENYLIST_\w+\]\] and \[CUSTOM\]$/,
  );
});

test("one delivered PDF records local activation and usage milestones until opt-out", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  // Exercise the first-run consent API independently of the welcome UI.
  expect(
    await welcome.evaluate(() =>
      chrome.runtime.sendMessage({
        type: "usage-consent",
        source: "welcome",
        enabled: true,
      }),
    ),
  ).toBe(true);
  await welcome.close();
  const state = () =>
    extension.worker.evaluate(
      async () =>
        (await chrome.storage.local.get("usageCountsV1")).usageCountsV1,
    );
  const panel = await extension.panel();
  await panel.locator("#pdf-file").setInputFiles(emailPdf());
  await expect(panel.locator("#pdf-insert")).toBeEnabled();
  const preview = {
    extension_installed: 1,
    pdf_processed: 1,
    first_pdf_processed: 1,
    active_day: 1,
  };
  await expect.poll(state).toMatchObject({ pending: preview });
  await panel.locator("#pdf-insert").click();
  await expect.poll(state).toMatchObject({
    pending: {
      ...preview,
      pdf_review_completed: 1,
      first_successful_masking: 1,
      activation_within_24_hours: 1,
      reversible_masking_used: 1,
      masking_completed: 1,
    },
  });
  const options = await extension.options();
  const sharing = options.locator("#usage-consent");
  await expect(sharing).toBeChecked();
  await sharing.uncheck();
  await expect.poll(state).toBeNull();
});
