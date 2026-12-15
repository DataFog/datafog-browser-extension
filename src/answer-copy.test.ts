// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { answerCopy } from "./answer-copy";

const VALUES = [
  { marker: "[[EMAIL_A]]", original: "jane@example.com" },
  { marker: "[[NAME_B]]", original: "Jane Doe" },
];

function rendered(html: string): HTMLElement {
  const answer = document.createElement("div");
  answer.className = "markdown prose";
  answer.innerHTML = html;
  return answer;
}

test("keeps headings, emphasis, lists and links as Markdown", () => {
  const copy = answerCopy(
    rendered(`
      <h2>Next steps</h2>
      <p>Email <strong>[[NAME_B]]</strong> at <a href="mailto:[[EMAIL_A]]">[[EMAIL_A]]</a>.</p>
      <ol>
        <li>Send the <em>draft</em>
          <ul><li>Attach the PDF</li></ul>
        </li>
        <li>Book a call</li>
      </ol>
      <blockquote><p>Thanks, [[NAME_B]]</p></blockquote>`),
    VALUES,
  )!;
  expect(copy.text).toBe(
    [
      "## Next steps",
      "",
      "Email **Jane Doe** at [jane@example.com](mailto:jane@example.com).",
      "",
      "1. Send the *draft*",
      "   - Attach the PDF",
      "2. Book a call",
      "",
      "> Thanks, Jane Doe",
    ].join("\n"),
  );
});

test("keeps tables as pipe tables and escapes pipes in cells", () => {
  const copy = answerCopy(
    rendered(`
      <table>
        <thead><tr><th>Name</th><th>Note</th></tr></thead>
        <tbody>
          <tr><td>[[NAME_B]]</td><td>a | b</td></tr>
          <tr><td>Sam</td></tr>
        </tbody>
      </table>`),
    VALUES,
  )!;
  expect(copy.text).toBe(
    [
      "| Name     | Note   |",
      "| -------- | ------ |",
      "| Jane Doe | a \\| b |",
      "| Sam      |        |",
    ].join("\n"),
  );
  expect(copy.html).toContain("<td>Jane Doe</td>");
});

test("keeps code blocks without the provider's label or buttons", () => {
  const copy = answerCopy(
    rendered(`
      <p>Run <code>send [[EMAIL_A]]</code>:</p>
      <pre><div>bash<button>Copy code</button></div><code class="language-bash">mail [[EMAIL_A]]
</code></pre>`),
    VALUES,
  )!;
  expect(copy.text).toBe(
    "Run `send jane@example.com`:\n\n```bash\nmail jane@example.com\n```",
  );
});

test("drops code formatting around a lone placeholder only", () => {
  const copy = answerCopy(
    rendered(
      "<p><code>[[NAME_B]]</code> runs <code>mail [[EMAIL_A]]</code>, not <code>[[EMAIL_X]]</code></p><pre><code>[[EMAIL_A]]</code></pre>",
    ),
    VALUES,
  )!;
  expect(copy.text).toBe(
    "Jane Doe runs `mail jane@example.com`, not `[[EMAIL_X]]`\n\n```\njane@example.com\n```",
  );
  expect(copy.html).toContain("<p>Jane Doe runs <code>mail");
});

test("strips provider attributes, unsafe links and extension nodes from HTML", () => {
  const copy = answerCopy(
    rendered(
      '<p class="x" data-start="1" style="color:red"><a href="javascript:alert(1)" target="_blank">[[NAME_B]]</a> <a href="https://example.com" rel="noopener">site</a></p>' +
        "<datafog-answer-control>Show originals</datafog-answer-control><svg></svg>",
    ),
    VALUES,
  )!;
  expect(copy.html).toBe(
    '<p><a>Jane Doe</a> <a href="https://example.com">site</a></p>',
  );
  expect(copy.text).toBe("Jane Doe [site](https://example.com)");
});

test("leaves unknown placeholders and returns null for a split marker", () => {
  expect(answerCopy(rendered("<p>[[EMAIL_X]]</p>"), VALUES)!.text).toBe(
    "[[EMAIL_X]]",
  );
  expect(answerCopy(rendered("<p>[[EMAIL<em>_A]]</em></p>"), VALUES)).toBe(
    null,
  );
});

test("never changes the provider's answer", () => {
  const answer = rendered("<p>[[EMAIL_A]]</p>");
  answerCopy(answer, VALUES);
  expect(answer.innerHTML).toBe("<p>[[EMAIL_A]]</p>");
});
