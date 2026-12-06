#!/usr/bin/env tsx
/**
 * Scores the saved runs of the current doorway judge against the labelled clusters in
 * evals/site-audit/doorway/ and prints the report as Markdown for the PR, without calling the model.
 * Exits non-zero when the judge hasn't met the bar. Run the judge itself with `pnpm judge:doorway`.
 *
 * Usage:
 *   cd packages/service
 *   pnpm eval:doorway
 */
import { doorwayEvalMeetsBar, formatDoorwayEvalReport } from "../src/local/site-audit/doorway/agreement";
import {
	readDoorwayEvalSet,
	readDoorwayJudgeEval,
	reviewDoorwayEvalSet,
} from "../src/local/site-audit/doorway/eval-set";
import { DOORWAY_JUDGE } from "../src/local/site-audit/doorway/judge";

const set = readDoorwayEvalSet();
const errors = reviewDoorwayEvalSet(set);
if (errors.length) {
	console.error(`The eval set isn't ready:\n${errors.map((error) => `- ${error}`).join("\n")}`);
	process.exit(2);
}
const saved = readDoorwayJudgeEval(DOORWAY_JUDGE);
if (saved.runs.length === 0) {
	console.error(`No saved runs of ${DOORWAY_JUDGE.model}, prompt ${DOORWAY_JUDGE.promptVersion}.`);
	process.exit(1);
}
console.log(formatDoorwayEvalReport(set, saved));
process.exit(doorwayEvalMeetsBar(set, saved) ? 0 : 1);
