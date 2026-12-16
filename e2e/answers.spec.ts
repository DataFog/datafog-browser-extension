import { test, expect } from "./fixtures";

const EMAIL = "jane@example.com";
const sites = ["chatgpt", "claude", "gemini", "grok", "deepseek"] as const;
const composers = {
  chatgpt: "#prompt-textarea",
  claude: '[data-testid="chat-input"]',
  gemini: ".ql-editor",
  grok: ".ProseMirror",
  deepseek: "textarea",
};

for (const site of sites) {
  test(`${site}: per-answer originals include repeated, adjacent and unknown markers without changing provider text`, async ({
    extension,
  }) => {
    const chat = await extension.newChat({ site });
    await chat.emulateMedia({ reducedMotion: "no-preference" });
    const badge = extension.badge(chat);
    const composer = chat.locator(composers[site]);
    await composer.fill(EMAIL);
    await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
    await badge.click(".dot");
    await badge.click(".pseudonymize");
    const read = () =>
      site === "deepseek" ? composer.inputValue() : composer.innerText();
    await expect.poll(read).toMatch(/\[\[EMAIL_[A-Z0-9]+\]\]/);
    const marker = (await read()).trim();
    const text = `${marker}${marker} / [[EMAIL_UNKNOWN]]`;
    await chat.evaluate(
      ({ site: fixtureSite, text: answerText, marker: knownMarker }) => {
        function answer(id: string, value: string) {
          const article = document.createElement("article");
          article.id = id;
          const content = document.createElement("div");
          content.className = "provider-text";
          if (fixtureSite === "chatgpt")
            content.dataset.messageAuthorRole = "assistant";
          if (fixtureSite === "claude") {
            article.dataset.testid = "assistant-message";
            content.dataset.cds = "Prose";
          }
          if (fixtureSite === "grok") content.dataset.responseMarkdown = "true";
          if (fixtureSite === "deepseek")
            content.classList.add(
              "ds-markdown",
              "ds-assistant-message-main-content",
            );
          content.textContent = value;
          if (fixtureSite === "gemini") {
            const model = document.createElement("model-response");
            const message = document.createElement("message-content");
            content.classList.add("markdown");
            message.append(content);
            model.append(message);
            article.append(model);
          } else article.append(content);
          const actions = document.createElement("div");
          // The test finds the site's own Copy by this; Grok's and DeepSeek's
          // profiles rely on their live markup, built below, instead
          actions.dataset.actions = "";
          const copy = document.createElement("button");
          copy.textContent = "Copy";
          copy.addEventListener(
            "click",
            () => void navigator.clipboard.writeText(value),
          );
          actions.append(copy);
          if (fixtureSite === "grok") {
            const response = document.createElement("div");
            response.id = `response-${id}`;
            const message = document.createElement("div");
            message.dataset.testid = "assistant-message";
            message.append(content);
            const footer = document.createElement("div");
            footer.dataset.testid = "response-footer-actions";
            actions.setAttribute("role", "toolbar");
            footer.append(actions);
            response.append(message, footer);
            article.append(response);
          } else if (fixtureSite === "deepseek") {
            const item = document.createElement("div");
            item.dataset.virtualListItemKey = id;
            const message = document.createElement("div");
            message.className = "ds-message";
            message.append(content);
            const footer = document.createElement("div");
            footer.className = "ds-flex";
            actions.className = "ds-flex";
            copy.className = "ds-button ds-button--icon";
            footer.append(actions);
            item.append(message, footer);
            article.append(item);
          } else
            (fixtureSite === "gemini"
              ? article.querySelector("model-response")!
              : article
            ).append(actions);
          document.querySelector("#answers")!.append(article);
        }
        answer("answer-one", answerText);
        answer("answer-two", knownMarker);
        answer("unknown-answer", "[[EMAIL_UNKNOWN]]");
      },
      { site, text, marker },
    );
    if (process.env.DATAFOG_EXPECT_SCOPED === "1") {
      await expect(chat.locator("datafog-answer-control:visible")).toHaveCount(
        3,
      );
      const control = extension.shadow(
        chat,
        "#answer-one datafog-answer-control",
      );
      await expect
        .poll(async () => (await control.state('[role="status"]')).text)
        .toContain("can't verify delivery");
      await expect(chat.locator("datafog-original")).toHaveCount(0);
      await expect(chat.locator("#answer-one .provider-text")).toHaveText(text);
      return;
    }
    await expect(chat.locator("datafog-answer-control:visible")).toHaveCount(2);
    const first = extension.shadow(chat, "#answer-one datafog-answer-control");
    const second = extension.shadow(chat, "#answer-two datafog-answer-control");
    await first.click("button");
    await expect
      .poll(async () => (await first.state("button")).text)
      .toContain("Show placeholders");
    await expect(chat.locator("datafog-original")).toHaveCount(1);
    expect(
      (await extension.shadow(chat, "datafog-original").state("*")).text,
    ).toBe(`${EMAIL}${EMAIL} / [[EMAIL_UNKNOWN]]`);
    expect((await first.state('[role="status"]')).text).toContain(
      "could not be restored",
    );
    const restored = extension.shadow(chat, "datafog-original");
    expect((await restored.state(".restored-value")).title).toContain(marker);
    expect((await restored.state(".restored-value")).text).toBe(EMAIL);
    const revealMotion = await restored.state(".restored-value");
    expect(revealMotion.animationName).toBe("original-in");
    expect(revealMotion.animationDuration).toBe("0.14s");
    for (const colorScheme of ["dark", "light"] as const) {
      await chat.emulateMedia({ colorScheme });
      const providerColor = await chat
        .locator("#answer-one .provider-text")
        .evaluate((element) => getComputedStyle(element).color);
      await expect
        .poll(async () => (await restored.state(".restored-value")).color)
        .toBe(providerColor);
      await expect(chat.locator("datafog-original")).toHaveCount(1);
      await expect
        .poll(
          async () => (await restored.state(".restored-value")).animationName,
        )
        .toBe("none");
      await expect(chat.locator("#answer-one .provider-text")).toHaveText(text);
    }
    await extension.context.grantPermissions(
      ["clipboard-read", "clipboard-write"],
      { origin: new URL(chat.url()).origin },
    );
    await chat.bringToFront();
    await chat.locator("#answer-one [data-actions] > button").click();
    await expect
      .poll(() => chat.evaluate(() => navigator.clipboard.readText()))
      .toBe(text);
    await first.click(".copy-originals");
    await expect
      .poll(() => chat.evaluate(() => navigator.clipboard.readText()))
      .toBe(`${EMAIL}${EMAIL} / [[EMAIL_UNKNOWN]]`);
    expect((await first.state('[role="status"]')).text).toContain(
      "Placeholders without a saved original stay as they are.",
    );
    await expect(chat.locator("#answer-one .provider-text")).toHaveText(text);
    await expect(chat.locator("#answer-two .provider-text")).toHaveText(marker);
    expect((await second.state("button")).text).toContain("Show originals");
    await expect(chat.locator("#answer-one")).not.toContainText(EMAIL);
    await expect(chat.locator("#sent-count")).toHaveText("0");
    await chat.emulateMedia({ reducedMotion: "reduce" });
    await second.click("button");
    await expect
      .poll(async () => (await second.state("button")).text)
      .toContain("Show placeholders");
    await expect(chat.locator("datafog-original")).toHaveCount(2);
    const reducedReveal = extension.shadow(
      chat,
      "datafog-original:last-of-type",
    );
    expect((await reducedReveal.state(".restored-value")).animationName).toBe(
      "none",
    );
    expect(
      (await reducedReveal.state(".restored-value")).animationDuration,
    ).toBe("0s");
    await first.click("button");
    await expect
      .poll(async () => (await first.state("button")).text)
      .toContain("Show originals");
    await expect(chat.locator("datafog-original")).toHaveCount(1);
    expect((await second.state("button")).text).toContain("Show placeholders");
    await chat
      .locator("#answer-one .provider-text")
      .evaluate((element, currentMarker) => {
        element.textContent = `Streaming ${currentMarker} completed`;
      }, marker);
    await expect(
      chat.locator("#answer-one datafog-answer-control"),
    ).toHaveCount(1);
    await first.click("button");
    await expect
      .poll(async () => (await first.state("button")).text)
      .toContain("Show placeholders");
    await expect(chat.locator("#answer-one .provider-text")).toHaveText(
      `Streaming ${marker} completed`,
    );
    await chat.locator("#answer-two").evaluate((element) => element.remove());
    await expect(chat.locator("datafog-answer-control:visible")).toHaveCount(1);
  });
}

test("a click on Show originals counts when the answer is rechecked mid-press", async ({
  extension,
}) => {
  test.skip(
    process.env.DATAFOG_EXPECT_SCOPED === "1",
    "Scoped builds disable Show originals",
  );
  const chat = await extension.newChat({ site: "chatgpt" });
  const badge = extension.badge(chat);
  const composer = chat.locator(composers.chatgpt);
  await composer.fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect
    .poll(() => composer.innerText())
    .toMatch(/\[\[EMAIL_[A-Z0-9]+\]\]/);
  const marker = (await composer.innerText()).trim();
  await chat.evaluate((knownMarker) => {
    const article = document.createElement("article");
    article.id = "streamed";
    const content = document.createElement("div");
    content.dataset.messageAuthorRole = "assistant";
    content.textContent = `Start ${knownMarker}`;
    const actions = document.createElement("div");
    actions.dataset.actions = "";
    article.append(content, actions);
    document.querySelector("#answers")!.append(article);
  }, marker);
  const control = extension.shadow(chat, "#streamed datafog-answer-control");
  await expect(chat.locator("#streamed datafog-answer-control")).toBeVisible();
  const { rect } = await control.state("button");
  await chat.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);

  // Change the text on the press, so every recheck lands before the release
  await chat.evaluate((knownMarker) => {
    document.addEventListener(
      "mousedown",
      () => {
        const content = document.querySelector(
          "#streamed [data-message-author-role]",
        )!;
        content.textContent = `First ${knownMarker}`;
        setTimeout(() => {
          content.textContent = `Second ${knownMarker}`;
        }, 50);
      },
      { capture: true, once: true },
    );
  }, marker);
  await chat.mouse.down();
  await expect(chat.locator("#streamed")).toContainText("Second");
  // Past the 200 ms between rechecks
  await chat.waitForTimeout(400);
  await chat.mouse.up();

  await expect
    .poll(async () => (await control.state("button")).text)
    .toContain("Show placeholders");
});

test("copy with originals keeps a table and list in the clipboard", async ({
  extension,
}) => {
  test.skip(
    process.env.DATAFOG_EXPECT_SCOPED === "1",
    "Scoped builds disable answer copy",
  );
  const chat = await extension.newChat({ site: "chatgpt" });
  const badge = extension.badge(chat);
  const composer = chat.locator(composers.chatgpt);
  await composer.fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect
    .poll(() => composer.innerText())
    .toMatch(/\[\[EMAIL_[A-Z0-9]+\]\]/);
  const marker = (await composer.innerText()).trim();
  await chat.evaluate((knownMarker) => {
    const article = document.createElement("article");
    article.id = "formatted";
    const content = document.createElement("div");
    content.dataset.messageAuthorRole = "assistant";
    content.innerHTML = `<h3>Contacts</h3><ul><li>Primary: <strong>${knownMarker}</strong></li></ul><table><thead><tr><th>Name</th><th>Email</th></tr></thead><tbody><tr><td>Jane</td><td>${knownMarker}</td></tr></tbody></table>`;
    const actions = document.createElement("div");
    actions.dataset.actions = "";
    article.append(content, actions);
    document.querySelector("#answers")!.append(article);
  }, marker);
  await extension.context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    { origin: new URL(chat.url()).origin },
  );
  await chat.bringToFront();
  const control = extension.shadow(chat, "#formatted datafog-answer-control");
  await expect(chat.locator("#formatted datafog-answer-control")).toBeVisible();
  await control.click(".copy-originals");
  await expect
    .poll(async () => {
      const text = await chat.evaluate(() => navigator.clipboard.readText());
      // Windows gives clipboard text CRLF line endings
      return text.replaceAll("\r\n", "\n");
    })
    .toBe(
      `### Contacts\n\n- Primary: **${EMAIL}**\n\n| Name | ${"Email".padEnd(EMAIL.length)} |\n| ---- | ${"-".repeat(EMAIL.length)} |\n| Jane | ${EMAIL} |`,
    );
  const html = await chat.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item.getType("text/html")).text();
  });
  expect(html).toContain(`<td>${EMAIL}</td>`);
  expect(html).toContain(`<strong>${EMAIL}</strong>`);
  await expect(chat.locator("#formatted td").nth(1)).toHaveText(marker);
});
