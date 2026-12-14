/** Score the synthetic browser artifacts, including extraction failures. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pdf112 } from "./pdf-fixtures.mjs";
const root = process.argv[2] ?? "output/pdf-112";
const manifest = JSON.parse(
  readFileSync(`${pdf112}/evaluation/manifest.json`, "utf8"),
);
const canonical = (type) =>
  ["STREET_ADDRESS", "ZIP_CODE"].includes(type) ? "ADDRESS" : type;
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
function merge(spans, text) {
  const merged = [];
  for (const span of spans.toSorted(
    (a, b) => a.start - b.start || b.end - a.end,
  )) {
    const last = merged.at(-1);
    if (
      last &&
      last.type === span.type &&
      span.start >= last.start &&
      (span.start <= last.end || /^\s*$/.test(text.slice(last.end, span.start)))
    )
      last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}
const equal = (a, b) =>
  a.type === b.type && a.start === b.start && a.end === b.end;
function evaluate(artifact, gold) {
  const doc = artifact.evidence.find((e) => e.extraction).extraction;
  const text = doc.pages.map((p) => p.text).join("\n\n");
  const found = [];
  for (const entry of artifact.evidence) {
    if (entry.request?.type !== "pdf-scan") continue;
    const offset = text.indexOf(entry.request.text);
    if (offset < 0) throw Error("Unmapped scan text");
    for (const f of entry.response.findings)
      found.push({
        type: canonical(f.entityType),
        start: offset + f.start,
        end: offset + f.end,
      });
  }
  const goldSpans = [],
    missing = [];
  for (const g of gold.sensitive) {
    const start = text.indexOf(g.text);
    if (start < 0) missing.push(g);
    else goldSpans.push({ type: g.type, start, end: start + g.text.length });
  }
  const predicted = merge(found, text),
    expected = merge(goldSpans, text);

  const tp = expected.filter((g) => predicted.some((p) => equal(g, p))).length;
  const any = expected.filter((g) =>
    predicted.some((p) => g.type === p.type && overlaps(g, p)),
  ).length;
  let unmasked = missing.length,
    partial = 0,
    full = 0;
  for (const g of goldSpans) {
    let covered = 0,
      total = 0;
    for (let i = g.start; i < g.end; i++)
      if (/\S/.test(text[i])) {
        total++;
        if (found.some((f) => i >= f.start && i < f.end)) covered++;
      }
    if (covered === total) full++;
    else if (!covered) unmasked++;
    else partial++;
  }
  const money = [...text.matchAll(/-?\$[\d,]+\.\d{2}/g)].map((m) => ({
    text: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  const corrupted = money.filter((m) =>
    found.some((f) => overlaps(f, m)),
  ).length;
  const rows = text.split("\n").filter((line) => /Studio Supply/.test(line));
  return {
    tp,
    predicted: predicted.length,
    expected: expected.length + missing.length,
    any,
    full,
    unmasked,
    partial,
    extractionMisses: missing.length,
    money: money.length,
    corrupted,
    transactions: rows.length,
    preserved: rows.filter((row) => artifact.inserted.includes(row)).length,
    elapsedMs: artifact.elapsedMs,
    peakRssKiB: artifact.peakRssKiB ?? 0,
    missedValues: gold.sensitive
      .filter((g) => artifact.inserted.includes(g.text))
      .map((g) => g.text),
  };
}
const results = [];
for (const detector of ["rampart", "cnn"])
  for (const split of ["development", "validation", "challenge"])
    for (const phase of ["baseline", "after"]) {
      const documents = [];
      for (const gold of manifest.filter((d) => d.split === split)) {
        const path = `${root}/${phase}-${detector}-${gold.file}.json`;
        if (existsSync(path))
          documents.push({
            file: gold.file,
            ...evaluate(JSON.parse(readFileSync(path, "utf8")), gold),
          });
      }
      if (!documents.length) continue;
      const sum = (key) => documents.reduce((n, d) => n + d[key], 0);
      const timings = documents
        .map((d) => d.elapsedMs)
        .toSorted((a, b) => a - b);
      results.push({
        phase,
        detector,
        split,
        documents: documents.length,
        precision: sum("tp") / sum("predicted"),
        recall: sum("tp") / sum("expected"),
        exactBoundaryAccuracy: sum("tp") / sum("any"),
        fullyMasked: sum("full"),
        missed: sum("unmasked"),
        partial: sum("partial"),
        extractionMisses: sum("extractionMisses"),
        financialValues: sum("money"),
        incorrectlyMaskedFinancialValues: sum("corrupted"),
        transactions: sum("transactions"),
        preservedTransactions: sum("preserved"),
        medianMs: timings[Math.floor(timings.length / 2)],
        p95Ms: timings[Math.ceil(timings.length * 0.95) - 1],
        peakRssMiB: Math.max(...documents.map((d) => d.peakRssKiB)) / 1024,
        details: documents,
      });
    }
writeFileSync(
  `${root}/evaluation.json`,
  JSON.stringify(results, null, 2) + "\n",
);
console.table(results.map(({ details: _details, ...row }) => row));
