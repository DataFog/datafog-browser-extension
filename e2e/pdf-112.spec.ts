/** Synthetic-only browser evidence. PDF_PHASE=baseline records without acceptance assertions. */
import { test, expect } from "./fixtures";
import { writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PdfDocument } from "../src/pdf";
import type { PdfFinding } from "../src/messages";
import { hasPdf112, pdf112 } from "../scripts/pdf-fixtures.mjs";

type Evidence = {
  extraction?: PdfDocument;
  request?: { type: string; text?: string };
  response?: { findings?: PdfFinding[] };
};
declare global {
  interface Window {
    pdfEvidence: Evidence[];
  }
}
const phase = process.env.PDF_PHASE ?? "after";
const actions = process.env.PDF_CORPUS ? ["replace"] : ["replace", "redact"];
// CI always has the fixtures; locally, skip with a pointer when they're absent.
if (!hasPdf112 && process.env.CI)
  throw new Error(`PDF 112 fixtures not found at ${pdf112}`);
test.skip(
  !hasPdf112,
  "Clone DataFog/datafog-test-fixtures next to this repo, or set DATAFOG_FIXTURES",
);
const read = (file: string) =>
  hasPdf112 ? JSON.parse(readFileSync(`${pdf112}/${file}`, "utf8")) : [];
const corpus: { file: string; split: string; sensitive: { text: string }[] }[] =
  read("evaluation/manifest.json");
const budgets: Record<
  string,
  Record<string, { coveredCharacters: number; overmaskedCharacters: number }>
> = read("evaluation/protection-baseline.json");
const fixtures = process.env.PDF_CORPUS
  ? corpus
      .filter((d) =>
        process.env.PDF_VALIDATION
          ? d.split === "validation"
          : d.split ===
            (process.env.PDF_CHALLENGE ? "challenge" : "development"),
      )
      .map((d) => `${pdf112}/evaluation/${d.file}`)
  : [`${pdf112}/issue-112.pdf`];
for (const detector of ["rampart", "cnn"])
  for (const fixture of fixtures)
    test(`issue 112 ${detector} ${actions.join(" and ")} ${fixture.split("/").at(-1)}`, async ({
      extension,
    }, testInfo) => {
      test.setTimeout(180000);
      const options = await extension.options();
      await options.locator("#detector").selectOption(detector);
      await expect
        .poll(() =>
          options.evaluate(
            async () =>
              (await chrome.runtime.sendMessage({ type: "settings-get" }))
                .detector,
          ),
        )
        .toBe(detector);
      await options.locator('input[value="ZIP_CODE"]').check();
      await expect
        .poll(() =>
          options.evaluate(
            async () =>
              (await chrome.runtime.sendMessage({ type: "settings-get" }))
                .entities,
          ),
        )
        .toContain("ZIP_CODE");
      const settings = await options.evaluate(() =>
        chrome.runtime.sendMessage({ type: "settings-get" }),
      );
      await options.close();

      for (const action of actions)
        await test.step(action, async () => {
          await extension.context.setOffline(false);
          const chat = await extension.newChat();
          const panel = await extension.panel();
          const outgoing: string[] = [];
          extension.context.on("request", (request) => {
            if (/^https?:/.test(request.url())) outgoing.push(request.url());
          });
          // The provider DOM was served by the local integration fixture; stay offline
          // throughout file selection, review, insertion and restoration.
          await extension.context.setOffline(true);
          await panel.evaluate(() => {
            const evidence: Evidence[] = [];
            window.pdfEvidence = evidence;
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            Object.defineProperty(chrome.runtime, "sendMessage", {
              value: async (request: { type: string }) => {
                const response = await send(request);
                if (request.type.startsWith("pdf-"))
                  evidence.push({ request, response });
                return response;
              },
            });
            const NativeWorker = Worker;
            Object.assign(globalThis, {
              Worker: class extends NativeWorker {
                constructor(url: string | URL, opts?: WorkerOptions) {
                  super(url, opts);
                  this.addEventListener("message", ({ data }) => {
                    if (data.kind === "result")
                      evidence.push({ extraction: data.result });
                  });
                }
              },
            });
          });
          await mkdir("output/pdf-112", { recursive: true });
          await chat.locator("#prompt-textarea").fill("");
          await panel.evaluate(() => {
            window.pdfEvidence.length = 0;
          });
          const cdp = process.env.PDF_MEMORY
            ? await extension.context.browser()!.newBrowserCDPSession()
            : undefined;
          let peakRssKiB = 0;
          const sampling = new AbortController();
          const sampler = (async () => {
            if (!cdp) return;
            while (!sampling.signal.aborted) {
              const processes = await cdp.send("SystemInfo.getProcessInfo");
              const { stdout } = await promisify(execFile)("ps", [
                "-o",
                "rss=",
                "-p",
                processes.processInfo.map((p) => p.id).join(","),
              ]);
              peakRssKiB = Math.max(
                peakRssKiB,
                stdout
                  .trim()
                  .split(/\s+/)
                  .reduce((sum, n) => sum + Number(n), 0),
              );
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          })();
          const started = Date.now();
          let elapsedMs: number;
          try {
            await panel.locator("#pdf-file").setInputFiles(fixture);
            await expect(panel.locator("#pdf-insert")).toBeEnabled({
              timeout: 120000,
            });
            elapsedMs = Date.now() - started;
          } finally {
            sampling.abort();
            await sampler;
            await cdp?.detach();
          }
          const captured = await panel.evaluate(() => window.pdfEvidence);
          const extractedDoc = captured.find((e) => e.extraction)!.extraction!;
          const source = extractedDoc.pages.map((p) => p.text).join("\n\n");
          // Read actual DOM highlights and independently verify all source coordinates.
          await panel.locator("#pdf-original").click();
          const highlights = [];
          for (let index = 0; index < extractedDoc.pages.length; index++) {
            await panel.locator("#pdf-page").selectOption(String(index));
            const marks = await panel
              .locator("#pdf-preview .pdf-inline-value")
              .evaluateAll((elements) =>
                elements.map((el) => ({
                  id: el.getAttribute("data-finding-id")!,
                  text: el.textContent,
                })),
              );
            for (const mark of marks) {
              const [page, start, end] = mark.id.split(":").map(Number);
              expect(page).toBe(index);
              expect(extractedDoc.pages[index].text.slice(start, end)).toBe(
                mark.text,
              );
            }
            highlights.push(marks);
          }
          await panel.locator("#pdf-page").selectOption("0");
          if (action === "redact") {
            await panel.locator('#pdf-all [data-mode="redact"]').click();
            await expect(panel.locator("#pdf-insert")).toBeEnabled();
          }
          if (!process.env.PDF_CORPUS)
            await panel.screenshot({
              path: testInfo.outputPath(`${detector}-${action}.png`),
            });
          await panel.locator("#pdf-insert").click();
          await expect(panel.locator("#pdf-inserted")).toBeVisible();
          const inserted = await chat.locator("#prompt-textarea").innerText();
          const evidence = await panel.evaluate(() => window.pdfEvidence);
          let restored: string | undefined;
          if (action === "replace") {
            await chat.evaluate((text) => {
              const article = document.createElement("article");
              const content = document.createElement("div");
              content.dataset.messageAuthorRole = "assistant";
              content.textContent = text;
              article.append(content);
              const answerActions = document.createElement("div");
              answerActions.dataset.actions = "";
              const copy = document.createElement("button");
              copy.textContent = "Copy";
              answerActions.append(copy);
              article.append(answerActions);
              document.querySelector("#answers")!.replaceChildren(article);
            }, inserted);
            await expect(
              chat.locator("datafog-answer-control:visible"),
            ).toHaveCount(1);
            await chat
              .locator("datafog-answer-control")
              .scrollIntoViewIfNeeded();
            await extension
              .shadow(chat, "datafog-answer-control")
              .click("button");
            await expect(chat.locator("datafog-original")).toHaveCount(1);
            restored = (
              await extension.shadow(chat, "datafog-original").state("*")
            ).text;
            expect(restored).toBe(source);
          }
          const name = `${phase}-${detector}-${fixture.split("/").at(-1)}${action === "redact" ? "-redact" : ""}`;
          await writeFile(
            `output/pdf-112/${name}.json`,
            JSON.stringify(
              {
                detector,
                action,
                elapsedMs,
                peakRssKiB,
                settings,
                // Relative, so records don't hold a local path
                fixture: fixture.slice(pdf112.length + 1),
                browser: extension.context.browser()!.version(),
                inserted,
                restored,
                highlights,
                outgoing,
                evidence,
              },
              null,
              2,
            ),
          );
          expect(outgoing).toEqual([]);
          await expect(chat.locator("#sent-count")).toHaveText("0");
          if (phase !== "baseline" && process.env.PDF_CORPUS) {
            const gold = corpus.find((d) => fixture.endsWith(d.file))!;
            const expected = budgets[gold.file][detector];
            const sensitive = new Set<number>();
            const protectedCharacters = new Set<number>();
            for (const value of gold.sensitive) {
              const start = source.indexOf(value.text);
              if (start >= 0)
                for (let i = start; i < start + value.text.length; i++)
                  if (/\S/.test(source[i])) sensitive.add(i);
            }
            for (const mark of highlights.flat()) {
              const [page, start, end] = mark.id.split(":").map(Number);
              const offset = extractedDoc.pages
                .slice(0, page)
                .reduce((sum, p) => sum + p.text.length + 2, 0);
              for (let i = offset + start; i < offset + end; i++)
                if (/\S/.test(source[i])) protectedCharacters.add(i);
            }
            const covered = [...sensitive].filter((i) =>
              protectedCharacters.has(i),
            ).length;
            const overmasked = [...protectedCharacters].filter(
              (i) => !sensitive.has(i),
            ).length;
            // Explicit floors preserve today's supported coverage while allowing
            // improvements. Known misses are documented, never claimed as passes.
            expect(covered).toBeGreaterThanOrEqual(expected.coveredCharacters);
            expect(overmasked).toBeLessThanOrEqual(
              expected.overmaskedCharacters,
            );
            expect(inserted.match(/-?\$[\d,]+\.\d{2}/g)).toEqual(
              source.match(/-?\$[\d,]+\.\d{2}/g),
            );
            for (const row of source
              .split("\n")
              .filter((line) => line.includes("Studio Supply")))
              expect(inserted).toContain(row);
          }
          if (phase !== "baseline" && !process.env.PDF_CORPUS) {
            for (const value of [
              "Jordan Rivera",
              "4827 Example Grove Lane",
              "San Rafael, CA 94901",
              "jordan.rivera@example.com",
              "(415) 555-0142",
              "1234567890",
            ]) {
              expect(inserted).not.toContain(value);
              expect(highlights.flat().map((h) => h.text)).toContain(value);
            }
            expect(inserted.match(/-?\$[\d,]+\.\d{2}/g)).toEqual(
              source.match(/-?\$[\d,]+\.\d{2}/g),
            );
            const transactions = source
              .split("\n")
              .filter((line) => /^\s*Nov \d{2}\s+Nov \d{2}/.test(line));
            expect(transactions).toHaveLength(40);
            for (const transaction of transactions)
              expect(inserted).toContain(transaction);
            expect(inserted).not.toContain("[ADDRESS]2.30");
            if (action === "redact") expect(inserted).not.toContain("[[");
          }
        });
    });
