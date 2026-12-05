#!/usr/bin/env tsx
/**
 * Runs the helpful-content judge once over every labelled page in evals/site-audit/helpful-content/,
 * adds the run to runs/<model>--<prompt version>.json, and prints the eval report as Markdown for the
 * PR. --resume finishes the latest run instead, judging only the pages it has no verdict for.
 * Calls Claude with ANTHROPIC_API_KEY, so it costs money: about $0.70 a run.
 *
 * Usage:
 *   cd packages/service
 *   pnpm judge:helpful-content [--resume]
 */
import { readFileSync } from "node:fs";
import { evalStatus, formatEvalReport, type SavedRun } from "../src/local/site-audit/helpful-content/agreement";
import {
	missingPageFiles,
	pageHtmlPath,
	readEvalSet,
	readJudgeEval,
	writeJudgeEval,
} from "../src/local/site-audit/helpful-content/eval-files";
import { reviewEvalSet } from "../src/local/site-audit/helpful-content/eval-set";
import {
	anthropicJudgeCall,
	HELPFUL_CONTENT_JUDGE,
	type JudgeCall,
	JudgeError,
	judgePage,
} from "../src/local/site-audit/helpful-content/judge";
import { readPageText } from "../src/local/site-audit/helpful-content/page-text";

const CONCURRENCY = 4;

const call = anthropicJudgeCall();
if (!call) {
	console.error("Set ANTHROPIC_API_KEY to run the judge.");
	process.exit(2);
}

const set = readEvalSet();
const review = reviewEvalSet(set);
const errors = [...review.errors, ...missingPageFiles(set).map((id) => `${id} has no page file`)];
if (errors.length) {
	console.error(`The eval set isn't ready:\n${errors.map((error) => `- ${error}`).join("\n")}`);
	process.exit(2);
}

const judge = HELPFUL_CONTENT_JUDGE;
const saved = readJudgeEval(judge);
const resume = process.argv.includes("--resume") ? saved.runs.at(-1) : undefined;
const run: SavedRun = resume ?? { ranAt: new Date().toISOString(), costUsd: 0, verdicts: {}, details: {} };
if (!resume) saved.runs.push(run);

const pending = set.pages.filter((page) => page.label && !run.verdicts[page.id]);
console.error(`Judging ${pending.length} pages with ${judge.model}, prompt ${judge.promptVersion}…`);

const canonical = (html: string) =>
	/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i.exec(html)?.[1] ?? "https://example.com/";

async function judgeOne(id: string, judgeCall: JudgeCall) {
	const html = readFileSync(pageHtmlPath(id), "utf8");
	try {
		const judgement = await judgePage(judgeCall, canonical(html), readPageText(html), judge);
		run.costUsd += judgement.costUsd;
		run.verdicts[id] = Object.fromEntries(judgement.verdicts.map((verdict) => [verdict.group, verdict.label]));
		run.details[id] = Object.fromEntries(judgement.verdicts.map(({ group, ...verdict }) => [group, verdict]));
	} catch (error) {
		if (error instanceof JudgeError) run.costUsd += error.costUsd;
		console.error(`  ${id}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

// The first call writes the rubric to the prompt cache; the rest read it.
const queue = [...pending];
const first = queue.shift();
if (first) await judgeOne(first.id, call);
await Promise.all(
	Array.from({ length: CONCURRENCY }, async () => {
		for (let page = queue.shift(); page; page = queue.shift()) await judgeOne(page.id, call);
	}),
);

writeJudgeEval(saved);
console.error(`This run has cost $${run.costUsd.toFixed(2)}.`);
console.log(formatEvalReport(set, saved));
process.exit(evalStatus(set, saved).every((check) => check.meetsBar) ? 0 : 1);
