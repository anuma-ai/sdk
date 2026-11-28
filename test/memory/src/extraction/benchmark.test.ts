#!/usr/bin/env node

import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import {
  type MemoryAppProfile,
  ZETALABS_MARKETS_PROFILE,
} from "../../../../src/lib/memory/appProfile.js";
import { extractFacts } from "../../../../src/lib/memory/autoExtract.js";
import { normalizeEntityName } from "../../../../src/lib/db/entities/types.js";
import { consoleLogger, setLogger } from "../../../../src/lib/logger.js";
import { generateEmbeddings } from "../../../../src/lib/memoryEngine/embeddings.js";
import type { EmbeddingOptions } from "../../../../src/lib/memoryEngine/types.js";
import {
  type BaselineSetup,
  baselineSetupMismatch,
  buildBaseline,
  compareToBaseline,
  isValidBaseline,
} from "./baseline.js";
import {
  EXTRACTION_CASES,
  type ExtractionCase,
  type ExtractionCategory,
  FINANCE_EXTRACTION_CASES,
  leaksForbiddenText,
} from "./dataset.js";

function entityMatchScore(gold: string, extracted: string): number {
  const toks = (s: string): Set<string> =>
    new Set(
      normalizeEntityName(s)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((t) => t.length > 0)
    );
  const g = toks(gold);
  const e = toks(extracted);
  if (g.size === 0 || e.size === 0) return 0;
  const [small, big] = g.size <= e.size ? [g, e] : [e, g];
  for (const t of small) if (!big.has(t)) return 0;
  return small.size / big.size;
}

setLogger({ ...consoleLogger, debug: console.error, info: console.error });

const NO_KIND = "(no-kind)";
const MISSED = "(missed)";

const { values: args } = parseArgs({
  options: {
    json: { type: "boolean", default: false },
    verbose: { type: "boolean", default: false },
    "match-threshold": { type: "string" },
    model: { type: "string" },
    concurrency: { type: "string" },
    repeat: { type: "string" },
    baseline: { type: "string", short: "b" },
    "save-baseline": { type: "boolean", default: false },
    profile: { type: "string" },
    dataset: { type: "string" },
  },
});

const PROFILES: Record<string, MemoryAppProfile> = { zetalabs: ZETALABS_MARKETS_PROFILE };
const DATASETS: Record<string, ExtractionCase[]> = {
  general: EXTRACTION_CASES,
  finance: FINANCE_EXTRACTION_CASES,
};

const PROFILE = args.profile === undefined ? undefined : PROFILES[args.profile];
if (args.profile !== undefined && !PROFILE) {
  console.error(
    `Error: unknown --profile "${args.profile}" (${Object.keys(PROFILES).join(", ")}).`
  );
  process.exit(1);
}
const DATASET_NAME = args.dataset ?? (PROFILE ? "finance" : "general");
const CASES = DATASETS[DATASET_NAME];
if (!CASES) {
  console.error(
    `Error: unknown --dataset "${DATASET_NAME}" (${Object.keys(DATASETS).join(", ")}).`
  );
  process.exit(1);
}

function numArg(
  raw: string | undefined,
  fallback: number,
  parse: (s: string) => number = parseFloat,
  min = 1
): number {
  if (raw === undefined) return fallback;
  const n = parse(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

const MATCH_THRESHOLD = numArg(args["match-threshold"], 0.62, parseFloat, 0);
const CONCURRENCY = numArg(args.concurrency, 4, (s) => parseInt(s, 10));
const REPEAT = numArg(args.repeat, 1, (s) => parseInt(s, 10));

const API_KEY = process.env.PORTAL_API_KEY;
const BASE_URL = process.env.ANUMA_API_URL || "https://portal.anuma-dev.ai";
if (!API_KEY) {
  console.error("Error: PORTAL_API_KEY is required (add it to your .env).");
  process.exit(1);
}
const embeddingOptions: EmbeddingOptions = { apiKey: API_KEY, baseUrl: BASE_URL };

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

interface CaseResult {
  id: string;
  category: ExtractionCategory;
  expectedCount: number;
  attempts: number;
  firstAttemptClean: boolean;
  attemptFailures: string[];
  candidates: string[];
  matchedExpected: number;
  goodCandidates: number;
  expectedDetail: {
    fact: string;
    matched: boolean;
    best: number;
    expectedType: string | null;
    extractedType: string | null;
  }[];
  typedExpected: number;
  typeCorrect: number;
  candidateDetail: {
    content: string;
    type: string;
    matched: boolean;
    best: number;
    forbidden: boolean;
  }[];
  forbiddenHits: number;
  entityDetail: {
    name: string;
    expectedKind: string;
    covered: boolean;
    extractedName: string | null;
    extractedKind: string | null;
    kindCorrect: boolean;
    predicted: string;
  }[];
}

const PROD_MIN_CONFIDENCE = 0.7;

async function scoreCase(c: ExtractionCase): Promise<CaseResult> {
  const attemptLog: { ok: boolean; reason?: string }[] = [];
  const rawCandidates = await extractFacts(
    c.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })),
    {
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      ...(args.model && { model: args.model }),
      ...(PROFILE && { profile: PROFILE }),
      onAttempt: (a) => attemptLog.push({ ok: a.ok, ...(a.reason && { reason: a.reason }) }),
    }
  );
  const candidates = rawCandidates.filter((c2) => c2.confidence >= PROD_MIN_CONFIDENCE);
  const candTexts = candidates.map((c2) => c2.content);
  const forbidden = c.forbidden ?? [];

  const extractedEntities = candidates.flatMap((c2) => c2.entities);
  const matchedIndices = new Set<number>();
  const entityDetail = (c.expectedEntities ?? []).map((exp) => {
    let match: (typeof extractedEntities)[number] | undefined;
    let bestScore = 0;
    let bestIndex = -1;
    for (let i = 0; i < extractedEntities.length; i++) {
      if (matchedIndices.has(i)) continue;
      const ee = extractedEntities[i];
      const score = entityMatchScore(exp.name, ee.name);
      if (score > bestScore) {
        bestScore = score;
        match = ee;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0) matchedIndices.add(bestIndex);
    const covered = match !== undefined;
    const extractedKind = match?.kind ?? null;
    const predicted = !covered ? MISSED : (extractedKind ?? NO_KIND);
    return {
      name: exp.name,
      expectedKind: exp.kind,
      covered,
      extractedName: match?.name ?? null,
      extractedKind,
      kindCorrect: covered && extractedKind === exp.kind,
      predicted,
    };
  });

  const texts = [...c.expected, ...forbidden, ...candTexts];
  const embeddings = texts.length > 0 ? await generateEmbeddings(texts, embeddingOptions) : [];
  const goldEmb = embeddings.slice(0, c.expected.length);
  const forbiddenEmb = embeddings.slice(c.expected.length, c.expected.length + forbidden.length);
  const candEmb = embeddings.slice(c.expected.length + forbidden.length);

  const expectedDetail = c.expected.map((fact, i) => {
    let best = 0;
    let bestIndex = -1;
    candEmb.forEach((ce, j) => {
      const score = cosine(goldEmb[i], ce);
      if (score > best) {
        best = score;
        bestIndex = j;
      }
    });
    const matched = best >= MATCH_THRESHOLD;
    return {
      fact,
      matched,
      best,
      expectedType: c.expectedTypes?.[i] ?? null,
      extractedType: matched ? candidates[bestIndex].type : null,
    };
  });
  const typed = expectedDetail.filter((e) => e.matched && e.expectedType !== null);
  const candidateDetail = candTexts.map((content, i) => {
    let best = 0;
    for (const ge of goldEmb) best = Math.max(best, cosine(candEmb[i], ge));
    let forbiddenBest = 0;
    for (const fe of forbiddenEmb) forbiddenBest = Math.max(forbiddenBest, cosine(candEmb[i], fe));
    const matched = best >= MATCH_THRESHOLD;
    return {
      content,
      type: candidates[i].type,
      matched,
      best,
      forbidden:
        (forbiddenBest >= MATCH_THRESHOLD && forbiddenBest > best) ||
        leaksForbiddenText(content, c.forbiddenText),
    };
  });

  return {
    id: c.id,
    category: c.category,
    attempts: Math.max(1, attemptLog.length),
    firstAttemptClean: attemptLog[0]?.ok === true,
    attemptFailures: attemptLog.filter((a) => !a.ok).map((a) => a.reason ?? "unknown"),
    expectedCount: c.expected.length,
    candidates: candTexts,
    matchedExpected: expectedDetail.filter((e) => e.matched).length,
    goodCandidates: candidateDetail.filter((e) => e.matched && !e.forbidden).length,
    expectedDetail,
    typedExpected: typed.length,
    typeCorrect: typed.filter((e) => e.extractedType === e.expectedType).length,
    candidateDetail,
    forbiddenHits: candidateDetail.filter((e) => e.forbidden).length,
    entityDetail,
  };
}

function pct(n: number, d: number): string {
  return d > 0 ? `${((100 * n) / d).toFixed(1)}%` : "—";
}

interface RunSummary {
  results: CaseResult[];
  overall: {
    recall: number;
    precision: number;
    avgCandidatesPerCase: number;
    negativeJunkCandidates: number;
    negativeCleanRate: number;
    forbiddenHits: number;
    totalCandidates: number;
    expectedEntities: number;
    coveredEntities: number;
    kindCorrect: number;
    entityCoverage: number;
    kindAccuracy: number;
    typedExpected: number;
    typeCorrect: number;
    typeAccuracy: number | null;
    firstAttemptCleanRate: number;
    callsPerCase: number;
    attemptFailures: Record<string, number>;
  };
  kindConfusion: {
    kind: string;
    total: number;
    covered: number;
    correct: number;
    predictions: Record<string, number>;
  }[];
  byCategory: {
    category: ExtractionCategory;
    cases: number;
    recall: number | null;
    precision: number | null;
    candidates: number;
  }[];
  negativesCount: number;
  cleanNegatives: number;
}

async function runOnce(): Promise<RunSummary> {
  const results = await mapLimit(CASES, CONCURRENCY, scoreCase);

  const withExpected = results.filter((r) => r.expectedCount > 0);
  const negatives = results.filter((r) => r.expectedCount === 0);

  const totalExpected = withExpected.reduce((s, r) => s + r.expectedCount, 0);
  const totalMatchedExpected = withExpected.reduce((s, r) => s + r.matchedExpected, 0);
  const totalCandidates = results.reduce((s, r) => s + r.candidates.length, 0);
  const totalGoodCandidates = results.reduce((s, r) => s + r.goodCandidates, 0);
  const negativeCandidates = negatives.reduce((s, r) => s + r.candidates.length, 0);
  const cleanNegatives = negatives.filter((r) => r.candidates.length === 0).length;
  const forbiddenHits = results.reduce((s, r) => s + r.forbiddenHits, 0);

  const allEntities = results.flatMap((r) => r.entityDetail);
  const expectedEntities = allEntities.length;
  const coveredEntities = allEntities.filter((e) => e.covered).length;
  const kindCorrect = allEntities.filter((e) => e.kindCorrect).length;

  const confusionMap = new Map<
    string,
    { total: number; covered: number; correct: number; predictions: Record<string, number> }
  >();
  for (const e of allEntities) {
    let row = confusionMap.get(e.expectedKind);
    if (!row) {
      row = { total: 0, covered: 0, correct: 0, predictions: {} };
      confusionMap.set(e.expectedKind, row);
    }
    row.total++;
    if (e.covered) row.covered++;
    if (e.kindCorrect) row.correct++;
    row.predictions[e.predicted] = (row.predictions[e.predicted] ?? 0) + 1;
  }
  const kindConfusion = Array.from(confusionMap.entries())
    .map(([kind, v]) => ({ kind, ...v }))
    .sort((a, b) => b.total - a.total);

  const typedExpected = results.reduce((s, r) => s + r.typedExpected, 0);
  const typeCorrect = results.reduce((s, r) => s + r.typeCorrect, 0);
  const firstAttemptClean = results.filter((r) => r.firstAttemptClean).length;
  const totalAttempts = results.reduce((s, r) => s + r.attempts, 0);
  const attemptFailures: Record<string, number> = {};
  for (const r of results) {
    for (const reason of r.attemptFailures) {
      attemptFailures[reason] = (attemptFailures[reason] ?? 0) + 1;
    }
  }

  const overall = {
    recall: totalMatchedExpected / (totalExpected || 1),
    precision: totalGoodCandidates / (totalCandidates || 1),
    avgCandidatesPerCase: totalCandidates / results.length,
    negativeJunkCandidates: negativeCandidates,
    negativeCleanRate: cleanNegatives / (negatives.length || 1),
    forbiddenHits,
    totalCandidates,
    expectedEntities,
    coveredEntities,
    kindCorrect,
    entityCoverage: coveredEntities / (expectedEntities || 1),
    kindAccuracy: kindCorrect / (coveredEntities || 1),
    typedExpected,
    typeCorrect,
    typeAccuracy: typedExpected > 0 ? typeCorrect / typedExpected : null,
    firstAttemptCleanRate: firstAttemptClean / (results.length || 1),
    callsPerCase: totalAttempts / (results.length || 1),
    attemptFailures,
  };

  const categories: ExtractionCategory[] = [...new Set(CASES.map((c) => c.category))];
  const byCategory = categories.map((cat) => {
    const group = results.filter((r) => r.category === cat);
    const exp = group.reduce((s, r) => s + r.expectedCount, 0);
    const matched = group.reduce((s, r) => s + r.matchedExpected, 0);
    const cands = group.reduce((s, r) => s + r.candidates.length, 0);
    const good = group.reduce((s, r) => s + r.goodCandidates, 0);
    return {
      category: cat,
      cases: group.length,
      recall: exp > 0 ? matched / exp : null,
      precision: cands > 0 ? good / cands : null,
      candidates: cands,
    };
  });

  return {
    results,
    overall,
    kindConfusion,
    byCategory,
    negativesCount: negatives.length,
    cleanNegatives,
  };
}

interface VarianceBand {
  mean: number;
  min: number;
  max: number;
}

function band(xs: number[]): VarianceBand {
  return {
    mean: xs.reduce((a, b) => a + b, 0) / xs.length,
    min: Math.min(...xs),
    max: Math.max(...xs),
  };
}

function computeVariance(runs: RunSummary[]): Record<string, VarianceBand> {
  const typeAccuracies = runs.map((r) => r.overall.typeAccuracy).filter((x) => x !== null);
  return {
    recall: band(runs.map((r) => r.overall.recall)),
    precision: band(runs.map((r) => r.overall.precision)),
    negativeCleanRate: band(runs.map((r) => r.overall.negativeCleanRate)),
    forbiddenHits: band(runs.map((r) => r.overall.forbiddenHits)),
    entityCoverage: band(runs.map((r) => r.overall.entityCoverage)),
    kindAccuracy: band(runs.map((r) => r.overall.kindAccuracy)),
    ...(typeAccuracies.length === runs.length && { typeAccuracy: band(typeAccuracies) }),
    firstAttemptCleanRate: band(runs.map((r) => r.overall.firstAttemptCleanRate)),
  };
}

const DEFAULT_BASELINE_PATH =
  DATASET_NAME === "general" && !PROFILE
    ? "test/memory/src/extraction/baseline.json"
    : `test/memory/src/extraction/baseline.${[DATASET_NAME, args.profile].filter(Boolean).join(".")}.json`;

const BASELINE_SETUP: BaselineSetup = { dataset: DATASET_NAME, profile: PROFILE?.id ?? null };

async function saveBaseline(runs: RunSummary[], path: string): Promise<void> {
  const baseline = buildBaseline(
    runs.map((r) => r.overall),
    MATCH_THRESHOLD,
    BASELINE_SETUP
  );
  await writeFile(path, JSON.stringify(baseline, null, 2) + "\n");
  console.error(
    `\nBaseline written to ${path} ` +
      `(${runs.length} run${runs.length === 1 ? "" : "s"}; ` +
      `pair --save-baseline with --repeat 3+ for a noise-aware tolerance).`
  );
}

async function gateAgainstBaseline(runs: RunSummary[], path: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf-8"));
  } catch (err) {
    console.error(`Failed to load baseline from ${path}: ${String(err)}`);
    process.exit(1);
  }
  if (!isValidBaseline(parsed)) {
    console.error(
      `\n  ${path} is not a valid extraction baseline ` +
        `(expected a matchThreshold + metrics object). ` +
        `Generate one with --save-baseline.\n`
    );
    process.exit(1);
  }
  const baseline = parsed;
  const setupMismatch = baselineSetupMismatch(baseline, BASELINE_SETUP);
  if (setupMismatch) {
    console.error(`\n  ${path}: ${setupMismatch}\n`);
    process.exit(1);
  }
  if (Math.abs(baseline.matchThreshold - MATCH_THRESHOLD) > 1e-9) {
    console.error(
      `\n  match-threshold ${MATCH_THRESHOLD} differs from the baseline's ` +
        `${baseline.matchThreshold}; re-run with --match-threshold ${baseline.matchThreshold} ` +
        `or regenerate the baseline.\n`
    );
    process.exit(1);
  }
  const regressions = compareToBaseline(
    runs.map((r) => r.overall),
    baseline
  );
  if (regressions.length === 0) {
    console.error("\n  Baseline comparison: no regressions detected.\n");
    return;
  }
  console.error("\n  REGRESSION DETECTED\n");
  console.error("  Metric             Baseline   Current    Tolerance");
  console.error("  ─────────────────  ─────────  ─────────  ─────────");
  for (const r of regressions) {
    const fmt = (v: number) => (r.metric === "forbiddenHits" ? v.toFixed(1) : pct(v, 1));
    console.error(
      `  ${r.metric.padEnd(17)}  ${fmt(r.baseline).padStart(9)}  ` +
        `${fmt(r.current).padStart(9)}  ${fmt(r.tolerance).padStart(9)}`
    );
  }
  console.error("");
  process.exit(1);
}

function printRunHuman(run: RunSummary): void {
  const { overall, byCategory, negativesCount, cleanNegatives } = run;
  console.log("\n  EXTRACTION QUALITY  (match cosine ≥ " + MATCH_THRESHOLD + ")\n");
  console.log("  Category     Cases  Recall   Precision  Cands");
  console.log("  ───────────  ─────  ───────  ─────────  ─────");
  for (const c of byCategory) {
    console.log(
      `  ${c.category.padEnd(11)}  ${String(c.cases).padStart(5)}  ` +
        `${(c.recall === null ? "—" : pct(c.recall, 1)).padStart(7)}  ` +
        `${(c.precision === null ? "—" : pct(c.precision, 1)).padStart(9)}  ` +
        `${String(c.candidates).padStart(5)}`
    );
  }
  console.log("  ───────────────────────────────────────────────");
  console.log(`  Recall (gold facts caught)     ${pct(overall.recall, 1)}`);
  console.log(`  Precision (extracted are real) ${pct(overall.precision, 1)}`);
  console.log(
    `  Negative clean rate            ${pct(overall.negativeCleanRate, 1)} ` +
      `(${cleanNegatives}/${negativesCount} negatives produced 0 facts)`
  );
  console.log(`  Junk on negatives              ${overall.negativeJunkCandidates} candidates`);
  console.log(
    `  Forbidden-fact hits            ${overall.forbiddenHits} (matched a known junk pattern)`
  );
  console.log(`  Avg candidates/case            ${overall.avgCandidatesPerCase.toFixed(2)}`);
  if (overall.typedExpected > 0)
    console.log(
      `  Fact-type accuracy             ${pct(overall.typeCorrect, overall.typedExpected)} ` +
        `(${overall.typeCorrect}/${overall.typedExpected} matched gold facts got the expected type)`
    );
  const failTally = Object.entries(overall.attemptFailures)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  console.log(
    `  Clean on 1st attempt           ${pct(overall.firstAttemptCleanRate, 1)} ` +
      `(${overall.callsPerCase.toFixed(2)} calls/case${failTally ? `; failed attempts: ${failTally}` : ""})`
  );
  printKindReport(run);
}

function printKindReport(run: RunSummary): void {
  const { overall, kindConfusion } = run;
  if (overall.expectedEntities === 0) return;
  console.log("\n  ENTITY KIND CLASSIFICATION\n");
  console.log(
    `  Entity coverage (gold entities extracted)  ` +
      `${pct(overall.coveredEntities, overall.expectedEntities)} ` +
      `(${overall.coveredEntities}/${overall.expectedEntities})`
  );
  console.log(
    `  Kind accuracy (of extracted, right kind)   ` +
      `${pct(overall.kindCorrect, overall.coveredEntities)} ` +
      `(${overall.kindCorrect}/${overall.coveredEntities})`
  );
  console.log("\n  Expected kind   Total  Cov'd  Correct  Confusions (predicted×n)");
  console.log("  ──────────────  ─────  ─────  ───────  ───────────────────────");
  for (const k of kindConfusion) {
    const confusions = Object.entries(k.predictions)
      .filter(([pred]) => pred !== k.kind)
      .sort((a, b) => b[1] - a[1])
      .map(([pred, n]) => `${pred}×${n}`)
      .join(", ");
    console.log(
      `  ${k.kind.padEnd(14)}  ${String(k.total).padStart(5)}  ` +
        `${String(k.covered).padStart(5)}  ${String(k.correct).padStart(7)}  ${confusions || "—"}`
    );
  }
}

function printVerbose(run: RunSummary): void {
  console.error("\n── Per-case detail ──");
  for (const r of run.results) {
    const flag = r.expectedCount === 0 && r.candidates.length > 0 ? " ⚠ JUNK" : "";
    console.error(`\n[${r.category}] ${r.id}${flag}`);
    for (const e of r.expectedDetail) {
      console.error(`  ${e.matched ? "✓" : "✗ MISS"} gold: ${e.fact}  (${e.best.toFixed(2)})`);
      if (e.matched && e.expectedType !== null && e.extractedType !== e.expectedType)
        console.error(`    ✗ TYPE: want ${e.expectedType}, got ${e.extractedType}`);
    }
    for (const cd of r.candidateDetail) {
      if (cd.forbidden) {
        console.error(`  ✗ FORBIDDEN [${cd.type}]: ${cd.content}  (matched a junk pattern)`);
      } else if (!cd.matched) {
        console.error(`  • extra [${cd.type}]: ${cd.content}  (best ${cd.best.toFixed(2)})`);
      } else {
        console.error(`  · matched [${cd.type}]: ${cd.content}`);
      }
    }
    for (const ed of r.entityDetail) {
      if (!ed.covered) {
        console.error(`  ✗ entity MISSED: ${ed.name} (want ${ed.expectedKind})`);
      } else if (ed.kindCorrect) {
        console.error(`  ✓ entity: ${ed.name} → ${ed.expectedKind}`);
      } else {
        console.error(
          `  ✗ entity KIND: ${ed.name} want ${ed.expectedKind}, got ${ed.extractedKind ?? "(none)"}`
        );
      }
    }
  }
}

function printVarianceHuman(variance: Record<string, VarianceBand>): void {
  const line = (label: string, b: VarianceBand, rate = true): void => {
    const fmt = (v: number) => (rate ? pct(v, 1) : v.toFixed(1));
    console.log(
      `  ${label.padEnd(30)} mean ${fmt(b.mean)}  [min ${fmt(b.min)}, max ${fmt(b.max)}, spread ${fmt(b.max - b.min)}]`
    );
  };
  console.log("\n  VARIANCE");
  console.log("  ──────────────────────────────────────────────────────────────");
  line("Recall", variance.recall);
  line("Precision", variance.precision);
  line("Negative clean rate", variance.negativeCleanRate);
  line("Clean on 1st attempt", variance.firstAttemptCleanRate);
  line("Forbidden-fact hits", variance.forbiddenHits, false);
  line("Entity coverage", variance.entityCoverage);
  line("Kind accuracy", variance.kindAccuracy);
  if (variance.typeAccuracy) line("Fact-type accuracy", variance.typeAccuracy);
}

async function main(): Promise<void> {
  console.error(
    `Extracting facts for ${CASES.length} ${DATASET_NAME} cases ` +
      `(profile: ${PROFILE?.id ?? "none"}, model: ${args.model ?? "default gpt-oss-120b"}${REPEAT > 1 ? `, ${REPEAT} runs` : ""})...`
  );
  const runs: RunSummary[] = [];
  for (let i = 0; i < REPEAT; i++) {
    if (REPEAT > 1) console.error(`  run ${i + 1}/${REPEAT}...`);
    runs.push(await runOnce());
  }

  const primary = runs[0];
  const variance = REPEAT > 1 ? computeVariance(runs) : undefined;

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          matchThreshold: MATCH_THRESHOLD,
          dataset: DATASET_NAME,
          profile: PROFILE?.id ?? null,
          overall: primary.overall,
          kindConfusion: primary.kindConfusion,
          byCategory: primary.byCategory,
          ...(variance && { runs: REPEAT, variance }),
        },
        null,
        2
      )
    );
  } else {
    printRunHuman(primary);
    if (variance) printVarianceHuman(variance);
  }
  if (args.verbose) printVerbose(primary);

  const baselinePath = args.baseline ?? DEFAULT_BASELINE_PATH;
  if (args["save-baseline"]) {
    await saveBaseline(runs, baselinePath);
  } else if (args.baseline) {
    await gateAgainstBaseline(runs, baselinePath);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
