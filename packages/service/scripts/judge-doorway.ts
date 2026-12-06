#!/usr/bin/env tsx
/**
 * Runs the doorway judge once over every labelled cluster in evals/site-audit/doorway/, adds the run
 * to runs/<model>--<prompt version>.json, and prints the eval report as Markdown for the PR.
 * Calls Claude with ANTHROPIC_API_KEY, so it costs money: about $1.50 a run.
 *
 * Usage:
 *   cd packages/service
 *   pnpm judge:doorway
 */
import type { SavedDoorwayRun } from "../src/local/site-audit/doorway/agreement";
import { formatDoorwayEvalReport } from "../src/local/site-audit/doorway/agreement";
import { clusterOutcome } from "../src/local/site-audit/doorway/audit";
import {
	readClusterPages,
	readDoorwayEvalSet,
	readDoorwayJudgeEval,
	reviewDoorwayEvalSet,
	writeDoorwayJudgeEval,
} from "../src/local/site-audit/doorway/eval-set";
import {
	anthropicDoorwayCall,
	DOORWAY_JUDGE,
	DoorwayJudgeError,
	judgeCluster,
} from "../src/local/site-audit/doorway/judge";
import { readCluster } from "../src/local/site-audit/doorway/reader";

const CONCURRENCY = 4;

const call = anthropicDoorwayCall();
if (!call) {
	console.error("Set ANTHROPIC_API_KEY to run the judge.");
	process.exit(2);
}

const set = readDoorwayEvalSet();
const errors = reviewDoorwayEvalSet(set);
if (errors.length) {
	console.error(`The eval set isn't ready:\n${errors.map((error) => `- ${error}`).join("\n")}`);
	process.exit(2);
}

const saved = readDoorwayJudgeEval(DOORWAY_JUDGE);
const run: SavedDoorwayRun = { ranAt: new Date().toISOString(), costUsd: 0, outcomes: {}, details: {} };
saved.runs.push(run);

const queue = set.clusters.filter((cluster) => cluster.label);
console.error(`Judging ${queue.length} clusters with ${DOORWAY_JUDGE.model}, prompt ${DOORWAY_JUDGE.promptVersion}…`);

async function judgeOne(id: string) {
	try {
		const judgement = await judgeCluster(call as NonNullable<typeof call>, readCluster(readClusterPages(id)));
		run.costUsd += judgement.costUsd;
		run.outcomes[id] = clusterOutcome(judgement);
		run.details[id] = {
			areaPages: judgement.areaPages,
			reason: judgement.reason,
			pages: judgement.pages.map(({ place, areaSpecific, reason, quote }) => ({ place, areaSpecific, reason, quote })),
		};
	} catch (error) {
		if (error instanceof DoorwayJudgeError) run.costUsd += error.costUsd;
		console.error(`  ${id}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

// The first call writes the instructions to the prompt cache; the rest read them.
const first = queue.shift();
if (first) await judgeOne(first.id);
await Promise.all(
	Array.from({ length: CONCURRENCY }, async () => {
		for (let cluster = queue.shift(); cluster; cluster = queue.shift()) await judgeOne(cluster.id);
	}),
);

writeDoorwayJudgeEval(saved);
console.log(formatDoorwayEvalReport(set, saved));
