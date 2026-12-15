// @vitest-environment happy-dom
import { expect, test } from "vitest";

import { siteFor, siteNames } from "./site";

test("knows each site, and treats an unknown host as ChatGPT", () => {
  expect(siteFor("chatgpt.com").name).toBe("ChatGPT");
  expect(siteFor("claude.ai").name).toBe("Claude");
  expect(siteFor("gemini.google.com").name).toBe("Gemini");
  expect(siteFor("grok.com").name).toBe("Grok");
  expect(siteFor("chat.deepseek.com").name).toBe("DeepSeek");
  expect(siteFor("localhost").name).toBe("ChatGPT");
});

test("finds Claude's answer prose, not the rest of its message", () => {
  document.body.innerHTML = `
    <div data-testid="assistant-message">
      <h3 class="sr-only">Claude responded: hi [[EMAIL_7KQ4ZM]]</h3>
      <div>Deciding how to answer.</div>
      <div data-cds="Prose"><p>hi [[EMAIL_7KQ4ZM]]</p></div>
      <span>just now</span>
    </div>`;
  const [selector] = siteFor("claude.ai").answers;

  const answers = document.querySelectorAll(selector);

  expect(answers).toHaveLength(1);
  expect(answers[0].textContent).toBe("hi [[EMAIL_7KQ4ZM]]");
});

test("finds Gemini's answer text, not its label", () => {
  document.body.innerHTML = `
    <model-response>
      <div class="model-response-label-announcer">Gemini said</div>
      <message-content>
        <div class="markdown"><p>hi [[EMAIL_7KQ4ZM]]</p></div>
      </message-content>
    </model-response>`;
  const [selector] = siteFor("gemini.google.com").answers;

  const answers = document.querySelectorAll(selector);

  expect(answers).toHaveLength(1);
  expect(answers[0].textContent).toBe("hi [[EMAIL_7KQ4ZM]]");
});

test("names every site in one list", () => {
  expect(siteNames()).toBe("ChatGPT, Claude, Gemini, Grok or DeepSeek");
});

test("finds Grok's answer text, not its heading", () => {
  document.body.innerHTML = `
    <div data-testid="assistant-message">
      <h2 class="sr-only">Grok</h2>
      <div class="response-content-markdown markdown">
        <p>hi [[EMAIL_7KQ4ZM]]</p>
      </div>
    </div>`;
  const selector = siteFor("grok.com").answers.join(",");

  const answers = document.querySelectorAll(selector);

  expect(answers).toHaveLength(1);
  expect(answers[0].textContent?.trim()).toBe("hi [[EMAIL_7KQ4ZM]]");
});

test("finds DeepSeek's send button and answer text", () => {
  document.body.innerHTML = `
    <div class="ds-message">
      <div class="ds-markdown ds-assistant-message-main-content">
        <p>hi [[EMAIL_7KQ4ZM]]</p>
      </div>
    </div>
    <div role="button" class="ds-button ds-button--primary ds-button--circle"></div>`;
  const site = siteFor("chat.deepseek.com");

  expect(document.querySelectorAll(site.sendButtons)).toHaveLength(1);
  const answers = document.querySelectorAll(site.answers[0]);
  expect(answers).toHaveLength(1);
  expect(answers[0].textContent?.trim()).toBe("hi [[EMAIL_7KQ4ZM]]");
});

test("finds Grok's current answer and its own buttons, not the prompt's", () => {
  document.body.innerHTML = `
    <div id="response-1">
      <div data-testid="user-message">[[EMAIL_7KQ4ZM]]</div>
      <div role="toolbar"><button aria-label="Copy message"></button></div>
    </div>
    <div id="response-2">
      <div role="article" data-testid="assistant-message">
        <div data-response-markdown="true"><p>hi [[EMAIL_7KQ4ZM]]</p></div>
      </div>
      <div data-testid="response-footer-actions">
        <div role="toolbar"><button aria-label="Copy response"></button></div>
      </div>
    </div>`;
  const site = siteFor("grok.com");
  const answers = document.querySelectorAll(site.answers[0]);
  expect(answers).toHaveLength(1);
  const container = answers[0].closest(site.answerContainer!)!;
  expect(container.id).toBe("response-2");
  expect(document.querySelectorAll(site.answerActions!)).toHaveLength(1);
  expect(container.querySelector(site.answerActions!)).not.toBeNull();
});

test("finds DeepSeek's answer buttons, not a code block's", () => {
  document.body.innerHTML = `
    <div data-virtual-list-item-key="2">
      <div class="ds-message">
        <div class="ds-markdown ds-assistant-message-main-content">
          <div class="ds-flex"><div role="button" class="ds-button--icon"></div></div>
          <p>hi [[EMAIL_7KQ4ZM]]</p>
        </div>
      </div>
      <div class="ds-flex"><div class="ds-flex" id="actions">
        <div role="button" class="ds-button ds-button--icon"></div>
      </div></div>
    </div>`;
  const site = siteFor("chat.deepseek.com");
  const container = document
    .querySelector(site.answers[0])!
    .closest(site.answerContainer!)!;
  const rows = container.querySelectorAll(site.answerActions!);
  expect(Array.from(rows, (row) => row.id)).toEqual(["actions"]);
});
