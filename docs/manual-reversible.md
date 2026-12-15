# Manual reversible selection experiment

Experimental and off by default. Normal builds keep existing behavior.

Depends on scoped restoration and Core restoration-only batches. No provider is authorized. The selection popover in Original and Preview offers Mask. Reversible mask stays disabled with an explanation unless a scoped build reports support for that selection. Typed phrases and bulk actions cannot request a new reversible manual save. There is no fallback from an explicit reversible request to permanent redaction.

```sh
node build.mjs --scoped-restoration --output-root output/scoped
DATAFOG_EXPECT_SCOPED=1 DATAFOG_TEST_BUILD_ROOT=output/scoped npx playwright test pdf-review -g 'manual one' --workers=1
```

The viewer carries an optional narrow choice. The panel owns the exact page selection and preview revision. Both processors validate the same source ranges. Before preparing replacements the vault host checks the scoped gate and adapter method. A reversible selection uses the whole batch's restoration-only writer to avoid saving the manual value for recall. This also means new automatic replacements in that same batch use restoration-only semantics. Existing remembered values and explicit rules remain independent. Approval requires a real CUSTOM marker at the selected position. A missing, suppressed or unexpected transformation blocks output. Before output, the selected occurrence can be changed with Mask or Keep, or restored with Undo. A kept occurrence is excluded from the manual batch. Undo restores the previous choices and requests a fresh preview.

Before enabling, require authenticated delivery and account proof, a compatible v5 reader, a recovery decision for copied-only markers, and a confirmed authorized browser round trip. The selection prototype alone cannot grant permission to reveal a value. Existing limitations of column inference and overlapping automatic detections still apply.
