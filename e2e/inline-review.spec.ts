import { ClosedShadow, expect, SAMPLE, test } from "./fixtures";

const HOST = "datafog-inline-controls";
const START = "Control+Shift+Space";
const APPLY = "[data-act=apply]";

async function detected(badge: ClosedShadow, count: number) {
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain(`${count} ${count === 1 ? "detail" : "details"} found`);
}

// The selection affordance, review and confirmation share a closed shadow root.
async function ready(controls: ClosedShadow, selector = APPLY) {
  await expect
    .poll(() => controls.state(selector))
    .toMatchObject({ visible: true, disabled: false });
}

test("inline review handles a held Enter through release, then Undo restores the unsent draft", async ({
  chat,
  badge,
}) => {
  const controls = new ClosedShadow(chat, HOST);
  const editor = chat.locator("#prompt-textarea");
  const draft = `${SAMPLE} or call 415-555-0123`;
  await editor.fill(draft);
  await detected(badge, 3);
  // In addition to the fixture's form, watch for sites listening on keyup.
  await chat.evaluate(() => {
    for (const type of ["keydown", "keyup"] as const)
      document.addEventListener(type, (event) => {
        if (event.key === "Enter")
          document.documentElement.dataset.enter = type;
      });
  });
  await editor.press(START);
  await ready(controls);
  expect((await controls.state(".meta span")).text).toBe("1 / 3");
  expect((await controls.state("[data-choice=replace]")).pressed).toBe("false");
  await chat.keyboard.press("Shift+Tab");
  expect((await controls.state(".meta span")).text).toBe("3 / 3");
  await chat.keyboard.press("Space"); // Keep the last detail.
  await ready(controls);
  await chat.keyboard.press("Tab"); // Wrap back to the first detail.
  await chat.keyboard.press("r");
  await ready(controls);
  await chat.keyboard.press("Space");
  await ready(controls);
  await chat.keyboard.press("Shift+Tab"); // Revisit and mask the kept card.
  expect((await controls.state("[data-choice=keep]")).pressed).toBe("true");
  await chat.keyboard.press("m");
  await ready(controls);
  expect((await controls.state("[data-act=apply] span")).text).toBe("Apply");
  await expect(editor).toHaveText(draft);

  await chat.keyboard.down("Enter");
  await chat.keyboard.down("Enter"); // Repeat while applying.
  await expect(editor).toHaveText(
    /^my email is \[EMAIL\] and card \[\[CREDIT_CARD_[A-Z0-9]+\]\] or call 415-555-0123$/,
  );
  await ready(controls, "[data-act=undo]");
  expect((await controls.state(".toast span")).text).toBe(
    "2 protected · 1 kept",
  );
  await chat.keyboard.down("Enter"); // Still held after the review has closed.
  await chat.keyboard.up("Enter");
  await expect(chat.locator("html")).not.toHaveAttribute("data-enter");
  await expect(chat.locator("#sent-count")).toHaveText("0");

  await controls.click("[data-act=undo]");
  await expect(editor).toHaveText(draft);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  // A separate, deliberate press outside review reaches the site again.
  await editor.press("Enter");
  await expect(chat.locator("#sent-count")).toHaveText("1");
  await expect(chat.locator("#sent-text")).toHaveText(draft);
});

test("Escape discards inline decisions without editing or sending the draft", async ({
  chat,
  badge,
}) => {
  const controls = new ClosedShadow(chat, HOST);
  const highlights = new ClosedShadow(chat, "datafog-highlights");
  const editor = chat.locator("#prompt-textarea");
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await editor.press(START);
  await ready(controls);
  await chat.keyboard.press("r");
  await ready(controls);
  expect((await highlights.state(".draft")).text).toContain("[EMAIL]");
  await chat.keyboard.press("Escape");
  await expect
    .poll(async () => (await controls.state(APPLY)).visible)
    .toBe(false);
  await expect(editor).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await editor.press(START);
  await ready(controls);
  expect((await controls.state("[data-choice=replace]")).pressed).toBe("false");
  expect((await controls.state(".meta span")).text).toBe("1 / 2");
});

test("Mask selection protects just the selected occurrence, leaving other detections untouched", async ({
  chat,
  badge,
}) => {
  const controls = new ClosedShadow(chat, HOST);
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("orchid and orchid for jane@example.com");
  await detected(badge, 1);
  await editor.evaluate((el) => {
    const text = el.firstChild!;
    const start = text.textContent!.lastIndexOf("orchid");
    window.getSelection()!.setBaseAndExtent(text, start, text, start + 6);
  });
  await ready(controls, "[data-act=manual]");
  await controls.click("[data-act=manual]");
  await ready(controls);
  expect((await controls.state(".review label")).visible).toBe(true);
  expect((await controls.state("[data-act=apply] span")).text).toBe("Apply");
  await controls.click(APPLY);
  await expect(editor).toHaveText(
    /^orchid and \[\[[A-Z_]+_[A-Z0-9]+\]\] for jane@example\.com$/,
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

for (const composer of ["contenteditable", "textarea"] as const)
  test(`Mask selection appears right under the selected word in a ${composer}`, async ({
    extension,
  }) => {
    const chat = await extension.newChat(
      composer === "textarea" ? { composer } : {},
    );
    const controls = new ClosedShadow(chat, HOST);
    const editor = chat.locator("#prompt-textarea");
    // Default fonts differ between computers, which moves the words
    await editor.evaluate((el) => {
      el.style.font = "16px monospace";
    });
    await editor.fill("Please send the orchid to jane@example.com");
    await detected(extension.badge(chat), 1);
    // A double-click selects the word under the pointer
    const box = (await editor.boundingBox())!;
    const y = box.y + 20;
    for (const x of [40, 180]) {
      const pointer = box.x + x;
      await chat.mouse.dblclick(pointer, y);
      await ready(controls, "[data-act=manual]");
      await expect
        .poll(async () => {
          const { rect } = await controls.state("[data-act=manual]");
          return Math.abs(rect.x + rect.width / 2 - pointer);
        })
        .toBeLessThan(60);
      const { rect } = await controls.state("[data-act=manual]");
      // Sites such as ChatGPT show their own menu above the selection
      expect(rect.y - y).toBeGreaterThan(0);
      expect(rect.y - y).toBeLessThan(40);
    }
  });

test("with shortcuts off, the badge and mouse still review a textarea without sending", async ({
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#keyboard-shortcuts").uncheck();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.close();

  const chat = await extension.newChat({ composer: "textarea" });
  await chat.emulateMedia({ reducedMotion: "reduce" });
  const badge = extension.badge(chat);
  const controls = new ClosedShadow(chat, HOST);
  const editor = chat.locator("#prompt-textarea");
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await chat.evaluate(() => {
    document.addEventListener("keydown", (event) => {
      if (event.ctrlKey && event.shiftKey && event.code === "Space") {
        event.preventDefault();
        document.documentElement.dataset.siteShortcut = "received";
      }
    });
  });
  await editor.press(START);
  await expect(chat.locator("html")).toHaveAttribute(
    "data-site-shortcut",
    "received",
  );
  expect((await controls.state(APPLY)).visible).toBe(false);
  await badge.click(".dot");
  await expect
    .poll(async () => (await badge.state(".inline-blur")).visible)
    .toBe(true);
  await badge.click(".inline-start");
  await ready(controls);
  expect((await controls.state("[data-choice=redact] kbd")).visible).toBe(
    false,
  );
  await controls.click("[data-choice=redact]");
  await ready(controls);
  await controls.click("[data-choice=keep]");
  await ready(controls);
  expect((await controls.state("[data-act=apply] span")).text).toBe("Apply");
  await controls.click(APPLY);
  await expect(editor).toHaveValue(
    "my email is [EMAIL] and card 4111 1111 1111 1111",
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

for (const site of ["claude", "gemini", "grok", "deepseek"] as const) {
  test(`${site} Enter applies the review without sending`, async ({
    extension,
  }) => {
    const chat = await extension.newChat({ site });
    const editor = chat.locator("[contenteditable=true],textarea").first();
    const controls = new ClosedShadow(chat, HOST);
    await editor.fill("Reach jane@example.com");
    await detected(extension.badge(chat), 1);
    await editor.press(START);
    await ready(controls);
    await chat.keyboard.press("r");
    await ready(controls);
    await chat.keyboard.press("Enter");
    await ready(controls, "[data-act=undo]");
    if (site === "deepseek") await expect(editor).toHaveValue("Reach [EMAIL]");
    else await expect(editor).toHaveText("Reach [EMAIL]");
    await expect(chat.locator("#sent-count")).toHaveText("0");
  });
}

test("review after a send warning cannot inherit the pending send", async ({
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.close();
  const chat = await extension.newChat();
  const badge = extension.badge(chat);
  const controls = new ClosedShadow(chat, HOST);
  const editor = chat.locator("#prompt-textarea");
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await editor.press("Enter");
  await ready(badge, ".inline-start");
  await badge.click(".inline-start");
  await ready(controls);
  await chat.locator('[data-testid="send-button"]').click();
  await chat
    .locator("form")
    .evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(chat.locator("#sent-count")).toHaveText("0");
  // The native send button took focus. Make one explicit edit from the composer.
  await editor.press("m");
  await editor.press("Enter");
  await ready(controls, "[data-act=undo]");
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("a first-word token has room for its outline without shifting the draft", async ({
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await chat.addStyleTag({
    content: "#prompt-textarea { padding: 0; border: 0 }",
  });
  const draft = "jane@example.com is the contact";
  await editor.fill(draft);
  await detected(badge, 1);
  await editor.press(START);
  await ready(new ClosedShadow(chat, HOST));
  await chat.keyboard.press("r");

  const highlights = new ClosedShadow(chat, "datafog-highlights");
  const token = await highlights.state(".token[aria-current=true]");
  expect(token.text).toBe("[EMAIL]");
  const view = (await highlights.state(".viewport")).rect;
  const overlay = (await highlights.state(".draft")).rect;
  const box = await editor.boundingBox();
  expect(token.rect.x).toBe(box!.x);
  expect(overlay.width).toBe(box!.width);
  expect(token.rect.x - view.x).toBeGreaterThanOrEqual(2);
  expect(
    view.x + view.width - (overlay.x + overlay.width),
  ).toBeGreaterThanOrEqual(2);
  await expect(editor).toHaveText(draft);
});

test("hover compares Mask and Redact with a fixed example and honors reduced motion", async ({
  chat,
  badge,
}) => {
  await chat.addStyleTag({ content: "main {margin-top:200px}" });
  const editor = chat.locator("#prompt-textarea");
  const controls = new ClosedShadow(chat, HOST);
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await editor.press(START);
  await ready(controls);
  const { x, y } = (await controls.state("[data-choice=replace]")).rect;
  await chat.mouse.move(x + 10, y + 10);
  await expect
    .poll(() => controls.state("#df-compare"))
    .toMatchObject({ visible: true });
  const text = (await controls.state("#df-compare")).text;
  expect(text).toContain("Can be restored");
  expect(text).toContain("Cannot be restored");
  expect(text).not.toContain("jane@example.com");
  expect(await controls.state("#df-compare .after")).toMatchObject({
    animationName: "df-reveal",
    animationDuration: "0.475s",
    animationDelay: "0.2s",
    animationDirection: "alternate",
    animationIterationCount: "2",
  });
  expect(
    await controls.state("#df-compare > div:last-child .after"),
  ).toMatchObject({
    animationDirection: "normal",
    animationIterationCount: "1",
  });
  await chat.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(
      async () => (await controls.state("#df-compare .after")).animationName,
    )
    .toBe("none");
});

test("circle popup compares Mask and Redact for all details and individual rows", async ({
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await badge.click(".dot");
  await ready(badge, ".bulk [data-mode=replace]");
  const hover = async (selector: string) => {
    const { x, y, width, height } = (await badge.state(selector)).rect;
    await chat.mouse.move(x + width / 2, y + height / 2);
  };
  expect((await badge.state("#df-compare")).visible).toBe(false);
  await hover(".pseudonymize");
  expect((await badge.state("#df-compare")).visible).toBe(true);
  for (const group of [".bulk", ".preview li"]) {
    for (const action of ["replace", "redact"]) {
      await hover(group + " [data-mode=" + action + "]");
      const tip = await badge.state("#df-compare");
      expect(tip.matches).toBe(1);
      expect(tip.visible).toBe(true);
      expect(tip.text).not.toContain("jane@example.com");
      expect((await badge.state("#df-compare .after")).animationDuration).toBe(
        "0.475s",
      );
    }
    await hover(group + " [data-mode=keep]");
    expect((await badge.state("#df-compare")).visible).toBe(false);
  }
  await chat.emulateMedia({ reducedMotion: "reduce" });
  // Tab backwards from the footer through the add field and Keep to Redact.
  await chat.keyboard.press("Shift+Tab");
  await chat.keyboard.press("Shift+Tab");
  await chat.keyboard.press("Shift+Tab");
  expect(
    (await badge.state(".preview li:last-child [data-mode=redact]")).focused,
  ).toBe(true);
  expect((await badge.state("#df-compare")).visible).toBe(true);
  expect((await badge.state("#df-compare .after")).animationName).toBe("none");
  await chat.keyboard.press("Escape");
  expect((await badge.state("#df-compare")).visible).toBe(false);
  await expect(editor).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("hovering the circle offers Blur and a direct route to review", async ({
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  const controls = new ClosedShadow(chat, HOST);
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  const { rect } = await badge.state(".dot");
  await chat.mouse.move(rect.x + 10, rect.y + 20);
  await ready(badge, ".tooltip .inline-start");
  const blur = (await badge.state(".tooltip .inline-blur input")).rect;
  await chat.mouse.move(blur.x + 3, blur.y + 4, { steps: 10 });
  await ready(badge, ".tooltip .inline-start");
  await chat.mouse.click(blur.x + 3, blur.y + 4);
  const highlights = new ClosedShadow(chat, "datafog-highlights");
  await expect
    .poll(async () => (await highlights.state(".blur")).matches)
    .toBe(2);
  await badge.click(".tooltip .inline-start");
  await ready(controls);
  await chat.keyboard.press("Space");
  await chat.keyboard.press("Space");
  await ready(controls);
  expect((await controls.state(APPLY)).text).toContain("Done");
  await chat.keyboard.press("Enter");
  await expect
    .poll(async () => (await controls.state(".toast")).visible)
    .toBe(true);
  await expect(editor).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("a keyboard selection can save an Always flag rule after Apply", async ({
  extension,
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  const controls = new ClosedShadow(chat, HOST);
  await editor.fill("orchid and jane@example.com");
  await detected(badge, 1);
  await editor.evaluate((el) =>
    window
      .getSelection()!
      .setBaseAndExtent(el.firstChild!, 0, el.firstChild!, 6),
  );
  await editor.press(START);
  await ready(controls);
  await controls.click(".review label");
  await chat.keyboard.press("Enter");
  await expect(editor).toHaveText(
    /^\[\[[A-Z_]+_[A-Z0-9]+\]\] and jane@example\.com$/,
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
  const options = await extension.options();
  await expect(options.locator("#denylist")).toContainText("orchid");
});

test("clicking the second repeated value changes only its occurrence", async ({
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  const controls = new ClosedShadow(chat, HOST);
  const highlights = new ClosedShadow(chat, "datafog-highlights");
  await editor.fill("jane@example.com and jane@example.com");
  await detected(badge, 2);
  const { rect } = await highlights.state('[data-index="1"]');
  await chat.mouse.click(rect.x + 4, rect.y + 5);
  await ready(controls);
  expect((await controls.state(".meta span")).text).toBe("2 / 2");
  await chat.keyboard.press("m");
  await ready(controls);
  await chat.keyboard.press("Enter");
  await expect(editor).toHaveText(
    /^jane@example\.com and \[\[EMAIL_[A-Z0-9]+\]\]$/,
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("partial Apply leaves skipped details flagged and send protection active", async ({
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.close();
  const chat = await extension.newChat();
  const editor = chat.locator("#prompt-textarea");
  const badge = extension.badge(chat);
  const controls = new ClosedShadow(chat, HOST);
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await editor.press(START);
  await ready(controls);
  await chat.keyboard.press("Tab");
  await chat.keyboard.press("r");
  await chat.keyboard.press("Enter");
  await ready(controls, "[data-act=undo]");
  await expect(editor).toHaveText(
    "my email is jane@example.com and card [CREDIT_CARD]",
  );
  await detected(badge, 1);
  expect((await controls.state(".toast span")).text).toBe("1 protected");
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await editor.press("Enter");
  await ready(badge, ".inline-start");
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("Enter with no choices leaves every detail available for review", async ({
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  const controls = new ClosedShadow(chat, HOST);
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await editor.press(START);
  await ready(controls);
  for (const action of ["replace", "redact", "keep"]) {
    expect((await controls.state(`[data-choice=${action}]`)).pressed).toBe(
      "false",
    );
  }
  await chat.keyboard.press("Enter");
  await ready(controls, ".toast");
  await expect(editor).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await detected(badge, 2);
  await editor.press(START);
  await ready(controls);
  expect((await controls.state(".meta span")).text).toBe("1 / 2");
});

test("one toolbar stays anchored above the draft through navigation and narrow layouts", async ({
  chat,
  badge,
}, testInfo) => {
  await chat.addStyleTag({
    content:
      "main {margin-top:220px} body {padding:12px} form {margin-right:0}",
  });
  const editor = chat.locator("#prompt-textarea");
  const controls = new ClosedShadow(chat, HOST);
  await editor.fill(SAMPLE);
  await detected(badge, 2);
  await editor.press(START);
  await ready(controls);
  for (const width of [1000, 420, 320]) {
    await chat.setViewportSize({ width, height: 720 });
    const form = (await chat.locator("form").boundingBox())!;
    await expect
      .poll(async () => {
        const { rect: r } = await controls.state(".review");
        return (
          r.y > 0 &&
          r.y + r.height <= form.y &&
          // Wait for the resize handler to center the toolbar on the form.
          // The CSS width cap alone can put it onscreen one frame earlier.
          Math.abs(r.x + r.width / 2 - (form.x + form.width / 2)) < 1 &&
          r.x >= 8 &&
          r.x + r.width <= width - 8
        );
      })
      .toBe(true);
    const toolbar = await controls.state(".review");
    expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
    const apply = (await controls.state(APPLY)).rect;
    await chat.keyboard.press("m");
    expect((await controls.state(".review")).rect).toEqual(toolbar.rect);
    expect((await controls.state(APPLY)).rect).toEqual(apply);
    expect((await controls.state("[data-act=apply] kbd")).text).toBe("Enter");
    await chat.screenshot({
      path: testInfo.outputPath("toolbar-" + width + ".png"),
    });
    await controls.click("[data-act=prev]");
    expect((await controls.state(".meta span")).text).toBe("1 / 2");
  }
});
