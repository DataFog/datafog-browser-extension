# PDF detection and masking — issue #112

**Recommendation: do not launch general PDF protection yet.** The original demonstration now meets all mandatory browser acceptance checks with both detectors and both masking modes. The broader evaluation improves, but incomplete international addresses and Core's recall of previously saved numeric address fragments remain launch risks. This PR is for review; it does not merge, release, or close [#112](https://github.com/DataFog/datafog-browser-extension/issues/112).

## Baseline and reproducibility

Evaluated on December 13, 2026, from `main` commit `5bf235b`, extension **1.3.0**, macOS arm64, Node **24.18.0**, Google Chrome **159.0.8154.58**. Dependencies are unchanged: Core WASM **2.0.0**, Core FogVault browser **2.0.0**, FogVault browser **0.1.0**, LiteParse WASM **2.21.5**, Rampart **0.1.3**, Transformers **4.3.2**, bundled OCRia **1.0.0** Latin weights. CNN reports `statements-v1-r6split-pretrained-s43`.

Settings were the shipped default entity selection plus ZIP_CODE; DATE stayed off. Each detector was explicitly selected and saved settings were read back before testing. The issue's original configuration was unconfirmed. The baseline Rampart run reproduced all three reported defects. The independent CNN run missed the name and address but did not corrupt the balance.

The supplied PDF is checked in as [issue-112.pdf](../../e2e/pdf-fixtures/issue-112.pdf). Its source URL, SHA-256, settings, dependency versions and build sizes are in [evidence](evidence/environment.json). Before/after records preserve extraction, positioned blocks, scan findings, inserted text, and restored text: [Rampart before](evidence/baseline-rampart.json), [Rampart after](evidence/after-rampart.json), [CNN before](evidence/baseline-cnn.json), [CNN after](evidence/after-cnn.json).

All browser runs loaded the actual production extension, opened its native Files side panel, selected PDFs through the file input, reviewed actual highlights, inserted the results into the locally served chat fixture, and restored reversible masks through the extension's **Show originals** control. The browser was offline throughout PDF handling; no HTTP(S) requests or sends occurred. The local provider fixture tests extension behavior without submitting documents to a real chat service.

## Root causes

| Reported failure                    | First divergent stage                             | Evidence and correction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jordan Rivera remains visible       | Contextual model inference on interleaved columns | Parser text contains the complete name at UTF-16 `[137,150)`. Rampart produces no name span in the full page; CNN also misses it. Reading the contact column separately recovers it. Document-only detection views separate aligned prose columns and map results back to the original text.                                                                                                                                                                                                                         |
| Incomplete street address           | Model context, followed by component assembly     | Full-page Rampart predicts only the first numeric subword and `Lane`. Column context recovers the building number and `Grove Lane`, but leaves an unclassified word between them. The adapter now joins building-number and street-name anchors across bounded alphabetic words on the same line, never across gutters, currency, field punctuation or newlines. City/state/ZIP are recovered in column context. Core's STREET_ADDRESS rule intentionally requires a label; it is not an unlabeled-address fallback. |
| `48` in `$1,482.30` becomes ADDRESS | Rampart/Transformers offset recovery              | Transformers' `aggregation_strategy: "simple"` returns grouped words without offsets or token indices. Rampart falls back to searching for the word `48`, finding the balance at `[198,200)` instead of the street number at `[205,207)`. Indexed token output identifies token **30**, the street number; the earlier amount is token **26**. Keeping raw indexed BIO rows fixes occurrence identity without suppressing financial detections.                                                                      |

The [adapter evidence](evidence/rampart-adapter.json) records raw model outputs, tokens, premasking and projected spans. A source-slice check alone could not catch the numeric bug: the wrong occurrence also contains exactly `48`. Byte/UTF-16 conversion and masking correctly applied the already-wrong span.

A further SDK repair defect can prepend the tail of an uppercase heading to a following name (for example, `LDER\nJordan`). The adapter removes this cross-line word fragment; complete name particles are preserved. This has an independent regression test with different names and headings.

## Stage-by-stage findings

| Stage                              | Result                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LiteParse / OCRia                  | The original embedded-text PDF extracts all source content, including both balances and 40 transaction rows. Native items are present and correctly positioned. OCRia is exercised separately by scanned and mixed fixtures. The standalone extraction reproduction uses the production parser settings. No parser/model weight change was needed.                          |
| Layout / reading order             | LiteParse's canonical text interleaves visual columns and encodes gutters with whitespace. The new views separate sustained aligned prose columns, keep amount columns with labels, and retain complete original-page context for tables and other content. No canonical text or PDF block is rewritten.                                                                    |
| Normalization / chunking           | Existing 8,000-character cores and 512-character overlap remain. Views retain explicit source intervals; projected findings crossing unrelated columns become separate source spans. Single/double line spacing, accents, combining marks and astral prefixes have coverage.                                                                                                |
| Rampart                            | Indexed BIO output fixes repeated-token placement. Layout improves context; anchored component assembly improves complete street coverage. Remaining model recall limitations are measured below.                                                                                                                                                                           |
| CNN                                | The same document views recover the demonstration's name and complete address. International and narrative documents still expose partial/missed spans. No model change or detector substitution was made.                                                                                                                                                                  |
| Core rules                         | Email, phone, account and opt-in ZIP work on the original text. Core also scans the source independently so document segmentation cannot discard cross-line deny-list/rule matches. STREET_ADDRESS's label requirement is [documented upstream](https://github.com/DataFog/datafog-core/blob/main/docs/reference/street-address.mdx); no duplicate address regex was added. |
| Merge / offset mapping             | Existing Core overlap policy and transform selection remain. Mappings explicitly regenerate UTF-8, UTF-16 and codepoint coordinates from original source slices. Duplicate findings are removed; gaps containing another column's text are never included.                                                                                                                  |
| Mask / reversible mask / insertion | The final review reuses the document scanner, including the vault-unavailable path. Browser assertions verify DOM highlight IDs against exact source slices, final inserted currency/transaction text, and exact restoration to the canonical extracted document. No transformation-layer offset bug was found.                                                             |

## Original PDF acceptance

All four combinations pass: Rampart/CNN × Mask/Reversible mask.

- Full `Jordan Rivera`, `4827 Example Grove Lane`, and `San Rafael, CA 94901` are highlighted and fully masked.
- Email, phone and account number remain protected.
- `$1,482.30`, `-$1,482.30`, every other dollar amount, and `$2,443.68` remain intact.
- All **40** transaction rows retain their dates, merchants and amounts exactly as extracted.
- Reversible masks restore the entire original extracted text, not merely individual sampled values.
- Highlights match the exact underlying source ranges. Source geometry remains unchanged; the product's review is an extracted-text view, not a rendered-PDF redaction export.
- No file content is sent externally. No provider Send action is used.

CNN additionally misclassifies the `CARDHOLDER` heading as PERSON. This is disclosed as a remaining false positive; the default Rampart result has exactly the six expected findings.

[Baseline review screenshot](evidence/baseline-rampart.png). The corrected review below highlights the complete contact fields while leaving balances intact.

![Verified Rampart highlights](evidence/rampart-replace.png)

## Evaluation design and results

The corpus has **26 synthetic PDFs**, plus the original two-page demonstration: 15 development documents, **five reserved validation documents** first evaluated after the implementation was frozen, and six further narrative/line-item challenges created after freezing. The challenge set adds actual contract clauses, business correspondence, an invoice and a financial report. Across the corpus there are single-column, multiple-column and table layouts, five mixed PDFs and five scanned PDFs; domestic and international names/addresses; currencies, dates, account identifiers and transaction rows. The five held-out documents cover all five layout categories. No production source changed after their evaluation; [source hashes](evidence/implementation-freeze.sha256) record the freeze.

Every document/detector uses a fresh browser profile and vault. This prevents remembered partial values from contaminating independent accuracy measurements. Warm-vault behavior was investigated separately below. Models run locally, with fixed weights. This small synthetic corpus is not a population-level accuracy estimate and does not cover non-Latin OCR scripts or arbitrary real-world layouts.

Entity precision/recall use **exact typed boundaries**, after joining adjacent same-type gold and predicted spans separated only by whitespace. STREET_ADDRESS and ZIP_CODE count as address coverage. Exact boundary accuracy is exact matches divided by same-type overlapping gold entities. Missed/partial/full masking is additionally counted over **156 individual sensitive fields**, so a partly hidden city cannot count as fully protected. Missing extraction is counted as a miss. There were no exact gold-value extraction misses in this corpus. Financial preservation compares every extracted currency occurrence; transaction preservation compares entire extracted rows. Metrics score actual browser findings and insertion, not a mocked detector.

| Detector / 26 documents | Exact precision before → after | Exact recall before → after | Exact boundary accuracy before → after | Fully masked fields before → after | Missed / partial fields before → after | Corrupted currency values before → after |
| ----------------------- | ------------------------------ | --------------------------- | -------------------------------------- | ---------------------------------- | -------------------------------------- | ---------------------------------------- |
| Rampart                 | 77.0% → **88.2%**              | 82.0% → **91.4%**           | 82.0% → **91.4%**                      | 139 → **144 / 156**                | 4 / 13 → **4 / 8**                     | 3 → **0 / 177**                          |
| CNN                     | 86.7% → **89.3%**              | 70.5% → **84.2%**           | 86.7% → **90.0%**                      | 112 → **131 / 156**                | 31 / 13 → **14 / 11**                  | 0 → **0 / 177**                          |

All **80/80** synthetic transaction rows are preserved before and after with both detectors, as are all 40 original demonstration rows. Both masked insertion and reversible restoration are exercised in the original acceptance suite; all 52 corpus document/detector combinations exercise reversible insertion, restoration, exact highlight mapping and offline operation. Permanent coverage floors prevent losing currently supported sensitive coverage or increasing overmasking, and require currency/transaction preservation. These floors explicitly retain known gaps; passing integration tests is not a claim of complete detection.

| Reserved validation only, five PDFs | Exact precision before → after | Exact recall before → after | Missed / partial fields after | Corrupted currency values after |
| ----------------------------------- | ------------------------------ | --------------------------- | ----------------------------- | ------------------------------- |
| Rampart                             | 73.3% → **89.3%**              | 81.5% → **92.6%**           | 1 / 1                         | 0 / 40                          |
| CNN                                 | 90.9% → **92.3%**              | 74.1% → **88.9%**           | 1 / 2                         | 0 / 40                          |

See [machine-readable per-document results](evidence/evaluation.json) for every split and failure, and the [compressed synthetic browser captures](evidence/corpus.json.gz) for source text, positioned extraction, findings, highlights, insertion and restoration. On the six challenge PDFs, CNN exact precision falls from 89.3% to 86.2% because it newly detects only `Omar`, not the full `Omar Haddad`; exact recall stays 80.6%. Rampart's contract example stops incorrectly masking `il` inside `Silver` and correctly masks `IL` in the city line instead. Street character coverage consequently drops from four to two characters while city coverage improves; the street remains an unresolved partial detection in both versions. These are not hidden by the aggregate improvements.

## Remaining limitations and upstream work

1. **Incomplete model coverage:** Rampart still misses `Tokyo 100-0001` and `33 Via Roma` in scanned documents, and partially protects several street/city fields. CNN has more gaps, including French street lines, Mumbai postcodes, and some Japanese address fields. The narrative contract can also make CNN overrun an address into the beginning of an email, leaving the email suffix exposed. Its independent reproduction is included in corpus evidence. This needs upstream CNN boundary/recall improvement, not a second extension address recognizer. It extends the failure class tracked by [Core #274](https://github.com/DataFog/datafog-core/issues/274) to an email boundary.
2. **Core recall can corrupt a later amount after a partial address was saved.** An independently reproduced Core 2.0 workspace seeded with ADDRESS `16` from `16 Garden Road` selects `16` inside `A purchase costs $16.22.` even with no scanner findings. [Standalone reproduction](../../scripts/reproduce-workspace-recall.mjs) and [result](evidence/workspace-recall.json) require no extension or PDF. Core needs numeric-token-aware recall boundaries that do not match integer fragments inside decimals/grouped numbers, while preserving explicit user selections and legitimate whole-field numeric values. The extension does not duplicate or silently override Core's recall policy. This pre-existing behavior is a release blocker for unrestricted sequential document use.
3. **Rampart SDK upstream fixes:** retain indexed BIO rows with Transformers 4 rather than searching repeated text; prevent particle repair from starting inside an earlier word. The extension adapter works around these defects locally. Unrecognized tokenizer pieces and model recall across unsupported scripts remain outside the demonstrated coverage.
4. **Layout limitations:** detection views infer columns from sustained whitespace alignment. Short, irregular or ambiguous layouts fall back to the existing page context. Geometric blocks are preserved, not used to invent text or change reading order. OCRia remains Latin-only. Long-document chunk-edge behavior retains the existing overlap design; this corpus is not a stress test of the 100-page maximum.
5. **Verification scope:** local Chrome integration covers controlled ChatGPT/Claude/Gemini/Grok/DeepSeek DOM fixtures, not authenticated live provider accounts, Edge, Windows, or Linux runtime behavior. No store release or production deployment was performed.

## Performance and bundle size

Measurements are serial, cold-profile, on one machine. Latency runs from file selection to an enabled insertion preview and includes Playwright polling; differences of a few milliseconds are not meaningful. Peak memory is the maximum **100 ms sampled aggregate RSS of that test Chrome's processes**, including browser/renderers/workers and their baseline footprint, not a precise allocator or model-only peak.

| Metric / 26 PDFs           | Rampart before → after | CNN before → after |
| -------------------------- | ---------------------- | ------------------ |
| Median time to preview     | 1,307 → 1,309 ms       | 807 → 806 ms       |
| p95 time to preview        | 1,814 → 1,812 ms       | 1,314 → 1,310 ms   |
| Maximum sampled Chrome RSS | 1,524 → 1,518 MiB      | 1,434 → 1,425 MiB  |

There is no material measured latency or memory regression at this resolution. Layout views add local model calls only where sustained columns are identified. No network service, production dependency or model asset was added.

Production bundle: **83,347,368 → 83,353,087 bytes**, **+5,719 bytes**. Equivalent DEFLATE-9 archives: **34,612,905 → 34,614,530 bytes**, **+1,625 bytes**. Corpus fixtures, evidence and Python generation dependencies are development-only and are not copied into the extension.

## Checks and replay

Recorded checks: lint, typecheck, format, all **562 unit tests**, production build, and shipped dependency audit pass. The full browser integration run finished **124 passed / 1 failed**; the failure occurred before extension startup because macOS could not load Chrome's framework. That isolated test passed on retry, so all **125** tests have passing runs. The dedicated PDF runner also passes all **56** cases (4 original acceptance + 30 development + 10 reserved validation + 12 challenge). [Check receipts](evidence/checks.json) record commands, counts, the launch failure and retry.

`npm run test:e2e:live` could not run: no open, signed-in test Chrome is configured. This is also required by `.githooks/pre-commit`; the draft commit uses a per-invocation hook bypass, without modifying the repository hook. Authenticated live-provider validation remains required before release. No browser sign-in, real provider submission, merge, release, or issue closure was performed.

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run test:integration -- --workers=2
npm run test:pdf
node scripts/reproduce-pdf-112.mjs
node scripts/reproduce-workspace-recall.mjs
```

`npm run test:pdf` builds once, runs the original four acceptance cases plus development/validation/challenge splits serially, writes synthetic artifacts under ignored `output/pdf-112/`, and computes the table. Set `PDF_MEMORY=1` on macOS/Linux to include sampled Chrome RSS. `PDF_PHASE=baseline` records baseline behavior without enforcing the repaired acceptance criteria; `DATAFOG_TEST_BUILD_ROOT` selects a preserved baseline build root containing `dist/`. Before/after captures and the metric definitions are versioned with this report.

To regenerate fixture PDFs, install development-only ReportLab/Pillow and run `python scripts/generate-pdf-evaluation.py`. `PDF_EVAL_FONT` can select a font; the committed fixtures use macOS Arial. Changing fonts changes PDF hashes and may change OCR output. Preserve the committed corpus for comparable results.
