#!/usr/bin/env tsx
/**
 * Scores a helpful-content judge run against the labelled pages in evals/site-audit/helpful-content/
 * and prints the result as Markdown for the PR. Exits non-zero when the judge misses the bar.
 *
 * Usage:
 *   cd packages/service
 *   pnpm eval:helpful-content <judge-run.json>
 *
 * A judge run is `{ "judge": { "model", "promptVersion" }, "verdicts": { "<page id>": { "<group>": "pass" | "warn" | "fail" } } }`.
 */
import { readFileSync } from "node:fs";
import {
	formatAgreementReport,
	judgeRunSchema,
	measureAgreement,
} from "../src/local/site-audit/helpful-content/agreement";
import { missingPageFiles, readEvalSet } from "../src/local/site-audit/helpful-content/eval-files";
import { reviewEvalSet } from "../src/local/site-audit/helpful-content/eval-set";

const runPath = process.argv[2];
if (!runPath) {
	console.error("Usage: eval-helpful-content <judge-run.json>");
	process.exit(2);
}

const set = readEvalSet();
const review = reviewEvalSet(set);
const errors = [...review.errors, ...missingPageFiles(set).map((id) => `${id} has no page file`)];
for (const warning of review.warnings) console.error(`warning: ${warning}`);
if (errors.length) {
	console.error(`The eval set isn't ready:\n${errors.map((error) => `- ${error}`).join("\n")}`);
	process.exit(2);
}

const run = judgeRunSchema.parse(JSON.parse(readFileSync(runPath, "utf8")));
const report = measureAgreement(set, run);
console.log(formatAgreementReport(report, run));
process.exit(report.meetsBar ? 0 : 1);
