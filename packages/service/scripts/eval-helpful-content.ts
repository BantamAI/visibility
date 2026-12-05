#!/usr/bin/env tsx
/**
 * Scores the saved runs of the current helpful-content judge against the labelled pages in
 * evals/site-audit/helpful-content/ and prints the report as Markdown for the PR, without calling
 * the model. Exits non-zero when a check's judge hasn't met the bar. Run the judge itself with
 * `pnpm judge:helpful-content`.
 *
 * Usage:
 *   cd packages/service
 *   pnpm eval:helpful-content
 */
import { evalStatus, formatEvalReport } from "../src/local/site-audit/helpful-content/agreement";
import { missingPageFiles, readEvalSet, readJudgeEval } from "../src/local/site-audit/helpful-content/eval-files";
import { reviewEvalSet } from "../src/local/site-audit/helpful-content/eval-set";
import { HELPFUL_CONTENT_JUDGE } from "../src/local/site-audit/helpful-content/judge";

const set = readEvalSet();
const review = reviewEvalSet(set);
const errors = [...review.errors, ...missingPageFiles(set).map((id) => `${id} has no page file`)];
for (const warning of review.warnings) console.error(`warning: ${warning}`);
if (errors.length) {
	console.error(`The eval set isn't ready:\n${errors.map((error) => `- ${error}`).join("\n")}`);
	process.exit(2);
}

const saved = readJudgeEval(HELPFUL_CONTENT_JUDGE);
if (saved.runs.length === 0) {
	console.error(`No saved runs of ${HELPFUL_CONTENT_JUDGE.model}, prompt ${HELPFUL_CONTENT_JUDGE.promptVersion}.`);
	process.exit(1);
}
console.log(formatEvalReport(set, saved));
process.exit(evalStatus(set, saved).every((check) => check.meetsBar) ? 0 : 1);
