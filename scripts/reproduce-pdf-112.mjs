/** Standalone synthetic reproduction: no extension, network, vault, or transforms.
 * npm ci && node scripts/reproduce-pdf-112.mjs
 */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { pdf112 } from "./pdf-fixtures.mjs";
import initPdf, { LiteParse, OcriaNano } from "@llamaindex/liteparse-wasm";
import initCore, {
  EmbeddedCnnDetector,
  scan,
} from "../node_modules/@datafog/wasm/dist/datafog_wasm.js";
const bytes = (path) => new Uint8Array(readFileSync(path));
await initPdf({
  module_or_path: bytes(
    "node_modules/@llamaindex/liteparse-wasm/pkg/liteparse_wasm_bg.wasm",
  ),
});
const ocr = OcriaNano.load({
  det: bytes("assets/ocria/det.onnx"),
  detMeta: bytes("assets/ocria/det.meta.json"),
  router: bytes("assets/ocria/router.onnx"),
  recLatin: {
    onnx: bytes("assets/ocria/rec_latin.onnx"),
    charset: bytes("assets/ocria/rec_latin.charset.json"),
  },
});
const parser = LiteParse.withOcriaNano(
  {
    ocrEnabled: true,
    outputFormat: "json",
    quiet: true,
    maxPages: 100,
    numWorkers: 1,
    dpi: 150,
    continueOnPageError: true,
    emitWordBoxes: true,
    preserveVerySmallText: true,
    keepHeadersFooters: true,
  },
  ocr,
);
const session = await parser.openBatchSession(
  bytes(`${pdf112}/issue-112.pdf`),
  1,
);
const pages = [];
try {
  for (
    let batch = await session.nextBatch();
    batch;
    batch = await session.nextBatch()
  )
    pages.push(...batch.result.pages);
} finally {
  session.free();
  parser.free();
  ocr.free();
}
await initCore({
  module_or_path: bytes("node_modules/@datafog/wasm/dist/datafog_wasm_bg.wasm"),
});
const cnn = new EmbeddedCnnDetector();
const entities = [
  "PERSON",
  "ADDRESS",
  "STREET_ADDRESS",
  "EMAIL",
  "PHONE",
  "ACCOUNT_NUMBER",
  "ZIP_CODE",
];
const column = "Jordan Rivera\n4827 Example Grove Lane\nSan Rafael, CA 94901";
const cases = [
  ...pages.map((p) => p.text),
  column,
  "4827 Example Grove Lane",
  "Street address: 4827 Example Grove Lane",
];
const results = cases.map((text) => ({
  text,
  rules: scan(text, {
    entities: entities.filter((e) => !["PERSON", "ADDRESS"].includes(e)),
  }),
  cnn: cnn.scan(text, { entities }, false),
}));
cnn.free();
mkdirSync("output/pdf-112", { recursive: true });
writeFileSync(
  "output/pdf-112/upstream-core.json",
  JSON.stringify({ pages, results }, null, 2) + "\n",
);
console.log(
  "Saved synthetic extraction and independent Core/CNN evidence to output/pdf-112/upstream-core.json",
);
